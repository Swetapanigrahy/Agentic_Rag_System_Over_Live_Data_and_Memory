import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import type { ConnectorProvider } from '../../../shared/schemas.ts';
import { getEnv } from '../config/env.ts';
import { logger } from '../config/logger.ts';
import { ConnectorModel, IndexedItemModel } from '../db/models.ts';
import { invokeMcpTool } from '../mcp/client.ts';
import { getActiveAIRuntime } from '../ai/registry.ts';
import { hashEmbeddingText, sharedEmbeddingService } from '../ai/embeddings.ts';
import { loadAndRefreshConnectorToken } from '../../../mcp-servers/shared/runtime.ts';

let redisConnection: IORedis | null = null;
let syncQueue: Queue | null = null;
let syncWorker: Worker | null = null;

export function getQueueStatus(): { redisConnected: boolean; workersActive: boolean } {
  return {
    redisConnected: redisConnection?.status === 'ready',
    workersActive: Boolean(syncWorker),
  };
}

/**
 * Incrementally indexes recent items from a connected live source into MongoDB
 * IndexedItem collection, checking sourceUpdatedAt so stale entries are refreshed.
 */
export async function syncConnectorIncremental(
  userId: string,
  provider: ConnectorProvider,
): Promise<{ indexed: number; skippedFresh: number }> {
  const aiRuntime = getActiveAIRuntime();
  let items: Array<{ externalId: string; title: string; content: string; url?: string; updatedAt: Date }> = [];

  if (provider === 'gmail') {
    const res = await invokeMcpTool({
      userId,
      provider: 'gmail',
      toolName: 'search_messages',
      rawArgs: { query: 'newer_than:30d', max: 12 },
    });
    const rawItems = (res.data.items as Array<Record<string, unknown>>) ?? [];
    items = rawItems.map((m) => ({
      externalId: String(m.threadId ?? m.id),
      title: String(m.subject ?? 'Gmail Thread'),
      content: String(m.snippet ?? ''),
      url: typeof m.url === 'string' ? m.url : undefined,
      updatedAt: m.date ? new Date(String(m.date)) : new Date(),
    }));
  } else if (provider === 'notion') {
    const res = await invokeMcpTool({
      userId,
      provider: 'notion',
      toolName: 'search_pages',
      rawArgs: { query: '', pageSize: 12 },
    });
    const rawItems = (res.data.items as Array<Record<string, unknown>>) ?? [];
    items = rawItems.map((p) => ({
      externalId: String(p.id),
      title: String(p.title ?? 'Notion Page'),
      content: `Notion page "${String(p.title ?? '')}" last edited ${String(p.lastEditedTime ?? '')}`,
      url: typeof p.url === 'string' ? p.url : undefined,
      updatedAt: p.lastEditedTime ? new Date(String(p.lastEditedTime)) : new Date(),
    }));
  } else if (provider === 'jira') {
    const res = await invokeMcpTool({
      userId,
      provider: 'jira',
      toolName: 'search_issues',
      rawArgs: { jql: 'ORDER BY updated DESC', maxResults: 15 },
    });
    const rawItems = (res.data.items as Array<Record<string, unknown>>) ?? [];
    items = rawItems.map((i) => ({
      externalId: String(i.key),
      title: `${String(i.key)}: ${String(i.summary ?? '')}`,
      content: `Status: ${String(i.status ?? '')}. Priority: ${String(i.priority ?? '')}. ${String(i.description ?? '')}`,
      url: typeof i.url === 'string' ? i.url : undefined,
      updatedAt: i.updated ? new Date(String(i.updated)) : new Date(),
    }));
  }

  let indexed = 0;
  let skippedFresh = 0;

  for (const item of items) {
    const existing = await IndexedItemModel.findOne({
      userId,
      source: provider,
      externalId: item.externalId,
    });

    if (
      existing &&
      existing.sourceUpdatedAt.getTime() >= item.updatedAt.getTime() &&
      existing.embeddingModel === aiRuntime.embeddingModel
    ) {
      skippedFresh += 1;
      continue;
    }

    let vector: number[] = [];
    let dimension = 0;
    const contentHash = hashEmbeddingText(item.content, aiRuntime.embeddingModel);
    try {
      const [emb] = await sharedEmbeddingService.embedBatch(
        aiRuntime.embeddingProvider,
        aiRuntime.embeddingModel,
        [`${item.title}\n${item.content}`],
      );
      vector = emb?.vector ?? [];
      dimension = emb?.dimension ?? 0;
    } catch {
      // keep content indexed even if embedding quota hit
    }

    await IndexedItemModel.findOneAndUpdate(
      { userId, source: provider, externalId: item.externalId },
      {
        $set: {
          title: item.title,
          content: item.content,
          url: item.url,
          contentHash,
          sourceUpdatedAt: item.updatedAt,
          embedding: vector,
          embeddingModel: aiRuntime.embeddingModel,
          embeddingDimension: dimension,
        },
      },
      { upsert: true },
    );
    indexed += 1;
  }

  await ConnectorModel.updateOne(
    { userId, provider },
    { $set: { lastSyncAt: new Date() } },
  );

  return { indexed, skippedFresh };
}

function normalizeRedisUrl(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  let cleaned = rawUrl.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || cleaned.startsWith('MY_')) return undefined;
  return cleaned;
}

export async function initializeBackgroundQueues(): Promise<void> {
  const env = getEnv();
  const redisUrl = normalizeRedisUrl(env.REDIS_URL);
  if (!redisUrl) {
    logger.info('REDIS_URL not configured; BullMQ background workers disabled (sync runs on demand)');
    return;
  }

  let candidate: IORedis | null = null;
  let lastRedisError: string | null = null;

  try {
    candidate = new IORedis(redisUrl, {
      maxRetriesPerRequest: null,
      lazyConnect: true,
      connectTimeout: 4_000,
      retryStrategy: (times) => (times > 1 ? null : 250),
    });

    // Always attach an error listener before connecting so ECONNRESET never crashes or spams stderr
    candidate.on('error', (err) => {
      lastRedisError = err instanceof Error ? err.message : String(err);
    });

    await candidate.connect();
    await candidate.ping();

    redisConnection = candidate;
    syncQueue = new Queue('nexus-mcp-jobs', { connection: redisConnection });
    syncQueue.on('error', (err) => {
      logger.info({ reason: err.message }, 'BullMQ queue error; continuing safely');
    });

    syncWorker = new Worker(
      'nexus-mcp-jobs',
      async (job) => {
        if (job.name === 'connector-sync') {
          const { userId, provider } = job.data as { userId: string; provider: ConnectorProvider };
          return syncConnectorIncremental(userId, provider);
        }
        if (job.name === 'token-refresh') {
          const { userId, provider } = job.data as { userId: string; provider: ConnectorProvider };
          await loadAndRefreshConnectorToken(userId, provider);
          return { refreshed: true };
        }
        return { ignored: true };
      },
      { connection: redisConnection, concurrency: 3 },
    );
    syncWorker.on('error', (err) => {
      logger.info({ reason: err.message }, 'BullMQ worker error; continuing safely');
    });

    logger.info('BullMQ queues and workers initialized on Redis');
  } catch (err) {
    const reason = lastRedisError || (err instanceof Error ? err.message : String(err));
    logger.info({ reason }, 'Redis unavailable; background sync will run on demand');
    if (candidate) {
      try {
        candidate.disconnect();
      } catch {
        // ignore disconnect cleanup error
      }
    }
    redisConnection = null;
    syncQueue = null;
    syncWorker = null;
  }
}

export async function enqueueConnectorSync(
  userId: string,
  provider: ConnectorProvider,
): Promise<{ queued: boolean; immediateResult?: { indexed: number; skippedFresh: number } }> {
  if (syncQueue && redisConnection?.status === 'ready') {
    await syncQueue.add('connector-sync', { userId, provider }, { attempts: 3, backoff: { type: 'exponential', delay: 2000 } });
    return { queued: true };
  }
  const immediateResult = await syncConnectorIncremental(userId, provider);
  return { queued: false, immediateResult };
}

export async function shutdownBackgroundQueues(): Promise<void> {
  if (syncWorker) await syncWorker.close().catch(() => {});
  if (syncQueue) await syncQueue.close().catch(() => {});
  if (redisConnection) {
    await redisConnection.quit().catch(() => {
      redisConnection?.disconnect();
    });
  }
}
