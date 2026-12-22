import crypto from 'node:crypto';
import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  CLIENT_URL: z.string().default('http://localhost:3000'),
  APP_URL: z.string().optional(),
  STRICT_ENV_VALIDATION: z
    .string()
    .optional()
    .default('false')
    .transform((v) => v === 'true'),

  MONGODB_URI: z.string().optional(),
  REDIS_URL: z.string().optional(),

  JWT_ACCESS_SECRET: z.string().optional(),
  JWT_REFRESH_SECRET: z.string().optional(),
  TOKEN_ENCRYPTION_KEY: z.string().optional(),
  TOKEN_ENCRYPTION_KEY_PREVIOUS: z.string().optional(),
  MCP_SERVICE_SECRET: z.string().optional(),

  MCP_GMAIL_URL: z.string().default('http://localhost:4101/mcp'),
  MCP_NOTION_URL: z.string().default('http://localhost:4102/mcp'),
  MCP_JIRA_URL: z.string().default('http://localhost:4103/mcp'),

  LLM_PROVIDER: z.enum(['gemini', 'openai', 'anthropic']).default('gemini'),
  GEMINI_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  LLM_MODEL_FAST: z.string().default('gemini-3.5-flash-lite'),
  LLM_MODEL_SMART: z.string().default('gemini-4-hydrogen'),
  EMBEDDING_MODEL: z.string().default('gemini-embedding-2'),
  LLM_FALLBACK_PROVIDER: z
    .enum(['', 'gemini', 'openai', 'anthropic'])
    .default(''),

  MAX_TOKENS_PER_RUN: z.coerce.number().int().positive().default(24000),
  MAX_COST_PER_RUN_USD: z.coerce.number().positive().default(0.25),
  DAILY_COST_LIMIT_PER_USER_USD: z.coerce.number().positive().default(5.0),

  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  NOTION_CLIENT_ID: z.string().optional(),
  NOTION_CLIENT_SECRET: z.string().optional(),
  ATLASSIAN_CLIENT_ID: z.string().optional(),
  ATLASSIAN_CLIENT_SECRET: z.string().optional(),

  LANGSMITH_TRACING: z
    .string()
    .optional()
    .default('false')
    .transform((v) => v === 'true'),
  LANGSMITH_API_KEY: z.string().optional(),
  LANGSMITH_PROJECT: z.string().default('nexus-mcp'),
});

export interface SetupChecklistItem {
  key: string;
  category: 'database' | 'llm' | 'security' | 'oauth' | 'observability' | 'queue';
  required: boolean;
  configured: boolean;
  message: string;
  action: string;
}

export interface ValidatedEnv extends z.infer<typeof EnvSchema> {
  resolvedJwtAccessSecret: string;
  resolvedJwtRefreshSecret: string;
  resolvedTokenEncryptionKey: string;
  resolvedMcpServiceSecret: string;
  resolvedAppUrl: string;
  checklist: SetupChecklistItem[];
  missingCritical: SetupChecklistItem[];
}

// Ephemeral in-memory fallback keys ONLY for local dev/test when env secrets aren't set yet.
// In strict/production mode, missing secrets fail fast at startup.
const ephemeralSecrets = {
  jwtAccess: crypto.randomBytes(32).toString('hex'),
  jwtRefresh: crypto.randomBytes(32).toString('hex'),
  tokenEnc: crypto.randomBytes(32).toString('hex'),
  mcpService: crypto.randomBytes(32).toString('hex'),
};

function isUsableSecret(val: string | undefined): boolean {
  if (!val) return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('MY_') || trimmed === 'changeme' || trimmed.includes('REPLACE_ME')) {
    return false;
  }
  return true;
}

export function validateEnvironment(
  rawEnv: NodeJS.ProcessEnv = process.env,
  options?: { strict?: boolean },
): ValidatedEnv {
  const parsed = EnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`NEXUS-MCP invalid environment configuration:\n${details}`);
  }

  const data = parsed.data;
  const strict = options?.strict ?? data.STRICT_ENV_VALIDATION;

  const providerKeyMap: Record<'gemini' | 'openai' | 'anthropic', { key: string; val?: string }> = {
    gemini: { key: 'GEMINI_API_KEY', val: data.GEMINI_API_KEY },
    openai: { key: 'OPENAI_API_KEY', val: data.OPENAI_API_KEY },
    anthropic: { key: 'ANTHROPIC_API_KEY', val: data.ANTHROPIC_API_KEY },
  };

  const activeProviderEntry = providerKeyMap[data.LLM_PROVIDER];
  const hasActiveLlmKey = isUsableSecret(activeProviderEntry.val);

  const checklist: SetupChecklistItem[] = [
    {
      key: activeProviderEntry.key,
      category: 'llm',
      required: true,
      configured: hasActiveLlmKey,
      message: hasActiveLlmKey
        ? `Active LLM provider (${data.LLM_PROVIDER}) credentials configured.`
        : `Missing ${activeProviderEntry.key} for LLM_PROVIDER="${data.LLM_PROVIDER}".`,
      action: `Set ${activeProviderEntry.key} in .env or Settings > Secrets.`,
    },
    {
      key: 'MONGODB_URI',
      category: 'database',
      required: strict,
      configured: isUsableSecret(data.MONGODB_URI),
      message: isUsableSecret(data.MONGODB_URI)
        ? 'External MongoDB / Atlas connection string configured.'
        : 'MONGODB_URI not set; using embedded real mongod (mongodb-memory-server) in non-strict dev mode.',
      action: 'Provide MongoDB Atlas or mongodb-atlas-local URI in MONGODB_URI for durable persistence & Atlas Vector Search.',
    },
    {
      key: 'REDIS_URL',
      category: 'queue',
      required: false,
      configured: isUsableSecret(data.REDIS_URL),
      message: isUsableSecret(data.REDIS_URL)
        ? 'Redis configured for BullMQ background workers and distributed rate limiting.'
        : 'REDIS_URL not set; rate limiting uses in-process store and background sync runs on demand.',
      action: 'Set REDIS_URL (e.g. redis://localhost:6379 or Upstash Redis) to enable BullMQ workers.',
    },
    {
      key: 'TOKEN_ENCRYPTION_KEY',
      category: 'security',
      required: strict,
      configured: isUsableSecret(data.TOKEN_ENCRYPTION_KEY) && (data.TOKEN_ENCRYPTION_KEY?.length ?? 0) >= 64,
      message: isUsableSecret(data.TOKEN_ENCRYPTION_KEY)
        ? 'AES-256-GCM token encryption key configured.'
        : 'Using ephemeral AES-256-GCM key for this process (set 64-hex TOKEN_ENCRYPTION_KEY before production).',
      action: 'Run `openssl rand -hex 32` and store as TOKEN_ENCRYPTION_KEY.',
    },
    {
      key: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET',
      category: 'oauth',
      required: false,
      configured: isUsableSecret(data.GOOGLE_CLIENT_ID) && isUsableSecret(data.GOOGLE_CLIENT_SECRET),
      message:
        isUsableSecret(data.GOOGLE_CLIENT_ID) && isUsableSecret(data.GOOGLE_CLIENT_SECRET)
          ? 'Gmail read-only OAuth credentials configured.'
          : 'Gmail OAuth credentials not set (Gmail connector will guide setup).',
      action: 'Configure Google Cloud OAuth 2.0 client with gmail.readonly scope.',
    },
    {
      key: 'NOTION_CLIENT_ID / NOTION_CLIENT_SECRET',
      category: 'oauth',
      required: false,
      configured: isUsableSecret(data.NOTION_CLIENT_ID) && isUsableSecret(data.NOTION_CLIENT_SECRET),
      message:
        isUsableSecret(data.NOTION_CLIENT_ID) && isUsableSecret(data.NOTION_CLIENT_SECRET)
          ? 'Notion public integration OAuth credentials configured.'
          : 'Notion OAuth credentials not set (Notion connector will guide setup).',
      action: 'Create a Notion Public Integration and set NOTION_CLIENT_ID / NOTION_CLIENT_SECRET.',
    },
    {
      key: 'ATLASSIAN_CLIENT_ID / ATLASSIAN_CLIENT_SECRET',
      category: 'oauth',
      required: false,
      configured: isUsableSecret(data.ATLASSIAN_CLIENT_ID) && isUsableSecret(data.ATLASSIAN_CLIENT_SECRET),
      message:
        isUsableSecret(data.ATLASSIAN_CLIENT_ID) && isUsableSecret(data.ATLASSIAN_CLIENT_SECRET)
          ? 'Jira Cloud Atlassian 3LO OAuth credentials configured.'
          : 'Jira OAuth credentials not set (Jira connector will guide setup).',
      action: 'Create an Atlassian OAuth 2.0 (3LO) app with read:jira-work, read:jira-user, offline_access.',
    },
    {
      key: 'LANGSMITH_API_KEY',
      category: 'observability',
      required: false,
      configured: data.LANGSMITH_TRACING && isUsableSecret(data.LANGSMITH_API_KEY),
      message:
        data.LANGSMITH_TRACING && isUsableSecret(data.LANGSMITH_API_KEY)
          ? `LangSmith tracing active (project: ${data.LANGSMITH_PROJECT}).`
          : 'LangSmith export disabled (in-app Trace Explorer still records all runs in MongoDB).',
      action: 'Set LANGSMITH_TRACING=true and LANGSMITH_API_KEY to stream traces to smith.langchain.com.',
    },
  ];

  const missingCritical = checklist.filter((item) => item.required && !item.configured);

  if (strict && missingCritical.length > 0) {
    const formatted = missingCritical
      .map((item) => `  [MISSING] ${item.key}\n    Reason: ${item.message}\n    Action: ${item.action}`)
      .join('\n');
    throw new Error(
      `\n=========================================================\n` +
        `NEXUS-MCP STARTUP FAILED — MISSING REQUIRED CREDENTIALS\n` +
        `=========================================================\n` +
        `${formatted}\n` +
        `See .env.example and docs/OAUTH_SETUP.md for full setup.\n`,
    );
  }

  const rawAppUrl = isUsableSecret(data.APP_URL) ? data.APP_URL! : data.CLIENT_URL;

  return {
    ...data,
    resolvedJwtAccessSecret: isUsableSecret(data.JWT_ACCESS_SECRET)
      ? data.JWT_ACCESS_SECRET!
      : ephemeralSecrets.jwtAccess,
    resolvedJwtRefreshSecret: isUsableSecret(data.JWT_REFRESH_SECRET)
      ? data.JWT_REFRESH_SECRET!
      : ephemeralSecrets.jwtRefresh,
    resolvedTokenEncryptionKey:
      isUsableSecret(data.TOKEN_ENCRYPTION_KEY) && (data.TOKEN_ENCRYPTION_KEY?.length ?? 0) >= 64
        ? data.TOKEN_ENCRYPTION_KEY!
        : ephemeralSecrets.tokenEnc,
    resolvedMcpServiceSecret: isUsableSecret(data.MCP_SERVICE_SECRET)
      ? data.MCP_SERVICE_SECRET!
      : ephemeralSecrets.mcpService,
    resolvedAppUrl: rawAppUrl.replace(/\/+$/, ''),
    checklist,
    missingCritical,
  };
}

let cachedEnv: ValidatedEnv | null = null;

export function getEnv(): ValidatedEnv {
  if (!cachedEnv) {
    cachedEnv = validateEnvironment(process.env);
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}
