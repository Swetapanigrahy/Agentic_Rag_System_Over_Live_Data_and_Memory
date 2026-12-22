import mongoose from 'mongoose';
import { getEnv } from '../config/env.ts';
import { logger } from '../config/logger.ts';
import { ATLAS_VECTOR_SEARCH_INDEXES } from './models.ts';

let memoryServerInstance: { getUri: () => string; stop: () => Promise<boolean> } | null = null;
let dbMode: 'external' | 'embedded-mongod' | 'disconnected' = 'disconnected';
let atlasVectorSearchSupported = false;
let connectPromise: Promise<void> | null = null;
let lastConnectError: string | null = null;
let externalFallbackWarning: string | null = null;
let lastConnectAttemptAt = 0;

const RETRY_COOLDOWN_MS = 15_000;

export function normalizeMongoUri(rawUri?: string): string | undefined {
  if (!rawUri) return undefined;
  let cleaned = rawUri.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || cleaned.startsWith('MY_')) return undefined;
  return cleaned;
}

export function formatDatabaseError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/whitelist|ReplicaSetNoPrimary|ServerSelectionError|ECONNREFUSED|ETIMEDOUT/i.test(raw)) {
    return (
      'Could not connect to MongoDB Atlas cluster. ' +
      'In MongoDB Atlas -> Security -> Network Access, add 0.0.0.0/0 (Allow Access from Anywhere) so Cloud Run dynamic IPs can connect, and verify your cluster is active and MONGODB_URI credentials are valid.'
    );
  }
  return raw;
}

export function getDatabaseStatus(): {
  connected: boolean;
  mode: 'external' | 'embedded-mongod' | 'disconnected';
  atlasVectorSearchSupported: boolean;
  error?: string;
  warning?: string;
} {
  return {
    connected: mongoose.connection.readyState === 1,
    mode: dbMode,
    atlasVectorSearchSupported,
    ...(lastConnectError ? { error: lastConnectError } : {}),
    ...(externalFallbackWarning ? { warning: externalFallbackWarning } : {}),
  };
}

export async function waitForDatabaseReady(timeoutMs = 15_000): Promise<void> {
  if (mongoose.connection.readyState === 1) return;

  // Fail fast during cooldown after a recent fatal connection failure
  if (
    !connectPromise &&
    lastConnectError &&
    Date.now() - lastConnectAttemptAt < RETRY_COOLDOWN_MS
  ) {
    throw new Error(lastConnectError);
  }

  if (!connectPromise) {
    connectPromise = connectDatabase();
  }

  await Promise.race([
    connectPromise,
    new Promise<void>((_resolve, reject) =>
      setTimeout(() => reject(new Error(lastConnectError || 'Database initialization timed out')), timeoutMs),
    ),
  ]);
}

export async function ensureIndexesAndMigrations(): Promise<void> {
  await mongoose.connection.syncIndexes();

  // Attempt to ensure Atlas Vector Search indexes when connected to Atlas / atlas-local.
  // Non-Atlas mongod instances safely ignore search index commands and fall back to
  // exact in-MongoDB + server-side cosine similarity over user-isolated vectors.
  const db = mongoose.connection.db;
  if (!db) return;

  for (const [collectionName, indexSpec] of Object.entries(ATLAS_VECTOR_SEARCH_INDEXES)) {
    try {
      const col = db.collection(collectionName);
      const existing = await col.listSearchIndexes().toArray();
      const found = existing.some((idx) => idx.name === indexSpec.name);
      if (!found) {
        await col.createSearchIndex({
          name: indexSpec.name,
          type: indexSpec.type,
          definition: indexSpec.definition,
        });
      }
      atlasVectorSearchSupported = true;
    } catch {
      atlasVectorSearchSupported = false;
    }
  }
}

async function startEmbeddedMongod(warning?: string): Promise<void> {
  // Start a genuine embedded mongod process (real MongoDB engine, real Mongoose queries/indexes).
  // Use /tmp for binary downloads so read-only container layers (e.g. Cloud Run) work reliably.
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  memoryServerInstance = await MongoMemoryServer.create({
    binary: {
      downloadDir: process.env.MONGOMS_DOWNLOAD_DIR || '/tmp/mongodb-binaries',
    },
    instance: { dbName: 'nexus_mcp' },
  });
  const embeddedUri = memoryServerInstance.getUri();
  dbMode = 'embedded-mongod';
  externalFallbackWarning = warning ?? null;
  await mongoose.connect(embeddedUri);
  logger.info({ mode: dbMode }, 'Started embedded real mongod (mongodb-memory-server)');
}

export async function connectDatabase(overrideUri?: string): Promise<void> {
  if (mongoose.connection.readyState === 1) {
    return;
  }
  if (connectPromise && !overrideUri) {
    return connectPromise;
  }

  const runConnect = async () => {
    lastConnectAttemptAt = Date.now();
    lastConnectError = null;
    externalFallbackWarning = null;
    const env = getEnv();
    const uri = normalizeMongoUri(overrideUri ?? env.MONGODB_URI);

    if (uri) {
      try {
        dbMode = 'external';
        await mongoose.connect(uri, {
          serverSelectionTimeoutMS: 6_000,
          connectTimeoutMS: 6_000,
          socketTimeoutMS: 45_000,
          // Force IPv4 so Node 22 Happy Eyeballs does not stall on Cloud Run -> Atlas SRV lookups
          family: 4,
        });
        logger.info({ mode: dbMode }, 'Connected to external MongoDB');
      } catch (externalErr) {
        const formatted = formatDatabaseError(externalErr);
        if (env.STRICT_ENV_VALIDATION) {
          throw new Error(formatted);
        }
        logger.warn(
          { reason: formatted },
          'External MongoDB unreachable in non-strict mode; starting embedded real mongod automatically',
        );
        await mongoose.disconnect().catch(() => {});
        await startEmbeddedMongod(formatted);
      }
    } else {
      if (env.STRICT_ENV_VALIDATION) {
        throw new Error(
          'MONGODB_URI is required when STRICT_ENV_VALIDATION=true. Provide a MongoDB Atlas or mongodb-atlas-local URI.',
        );
      }
      await startEmbeddedMongod();
    }

    await ensureIndexesAndMigrations();
  };

  connectPromise = runConnect().catch(async (err) => {
    lastConnectError = formatDatabaseError(err);
    connectPromise = null;
    await mongoose.disconnect().catch(() => {});
    throw new Error(lastConnectError);
  });

  return connectPromise;
}

export async function disconnectDatabase(): Promise<void> {
  connectPromise = null;
  lastConnectError = null;
  lastConnectAttemptAt = 0;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  if (memoryServerInstance) {
    await memoryServerInstance.stop();
    memoryServerInstance = null;
  }
  dbMode = 'disconnected';
}
