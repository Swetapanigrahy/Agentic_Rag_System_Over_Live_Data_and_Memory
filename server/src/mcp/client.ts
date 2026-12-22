import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import type { ConnectorProvider } from '../../../shared/schemas.ts';
import { getEnv } from '../config/env.ts';
import { signMcpServiceToken, verifyMcpServiceToken } from '../security/encryption.ts';
import { createGmailMcpServer } from '../../../mcp-servers/gmail/tools.ts';
import { createNotionMcpServer } from '../../../mcp-servers/notion/tools.ts';
import { createJiraMcpServer } from '../../../mcp-servers/jira/tools.ts';

// Strict read-only allow-list of MCP tools with Zod input validation
export const MCP_TOOL_SCHEMAS: Record<
  ConnectorProvider,
  Record<string, z.ZodType<Record<string, unknown>>>
> = {
  gmail: {
    search_messages: z.object({
      query: z.string().default(''),
      afterDate: z.string().optional(),
      beforeDate: z.string().optional(),
      labels: z.array(z.string()).optional(),
      max: z.number().int().min(1).max(20).default(8),
    }),
    get_thread: z.object({ threadId: z.string().min(1) }),
    list_labels: z.object({}),
  },
  notion: {
    search_pages: z.object({
      query: z.string().default(''),
      pageSize: z.number().int().min(1).max(20).default(8),
    }),
    get_page: z.object({ pageId: z.string().min(1) }),
    query_database: z.object({
      databaseId: z.string().min(1),
      filter: z.record(z.string(), z.unknown()).optional(),
      sorts: z.array(z.record(z.string(), z.unknown())).optional(),
      pageSize: z.number().int().min(1).max(25).default(10),
    }),
    get_page_history_metadata: z.object({ pageId: z.string().min(1) }),
  },
  jira: {
    search_issues: z.object({
      jql: z.string().default('ORDER BY updated DESC'),
      changedSince: z.string().optional(),
      maxResults: z.number().int().min(1).max(25).default(10),
    }),
    get_issue: z.object({ key: z.string().min(2) }),
    list_projects: z.object({}),
    get_sprint_issues: z.object({
      projectKey: z.string().optional(),
      maxResults: z.number().int().min(1).max(25).default(15),
    }),
  },
};

export function isToolAllowed(provider: ConnectorProvider, toolName: string): boolean {
  return Boolean(MCP_TOOL_SCHEMAS[provider]?.[toolName]);
}

function getMcpEndpointUrl(provider: ConnectorProvider): string {
  const env = getEnv();
  if (provider === 'gmail') return env.MCP_GMAIL_URL;
  if (provider === 'notion') return env.MCP_NOTION_URL;
  return env.MCP_JIRA_URL;
}

async function isRemoteMcpReachable(provider: ConnectorProvider): Promise<boolean> {
  if (process.env.MCP_FORCE_IN_PROCESS === 'true') return false;
  const endpoint = getMcpEndpointUrl(provider);
  const healthUrl = endpoint.replace(/\/mcp\/?$/, '/health');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 800);
  try {
    const res = await fetch(healthUrl, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    clearTimeout(timer);
    return false;
  }
}

export interface McpToolExecutionResult {
  provider: ConnectorProvider;
  toolName: string;
  transportMode: 'streamable-http' | 'in-memory-mcp';
  durationMs: number;
  data: Record<string, unknown>;
}

export async function invokeMcpTool(params: {
  userId: string;
  provider: ConnectorProvider;
  toolName: string;
  rawArgs: Record<string, unknown>;
  timeoutMs?: number;
  maxRetries?: number;
}): Promise<McpToolExecutionResult> {
  const { userId, provider, toolName, rawArgs } = params;
  const schema = MCP_TOOL_SCHEMAS[provider]?.[toolName];
  if (!schema) {
    throw new Error(
      `Security policy blocked tool "${toolName}" on "${provider}". Only allow-listed read-only tools are permitted.`,
    );
  }

  const parsedArgs = schema.safeParse(rawArgs ?? {});
  if (!parsedArgs.success) {
    throw new Error(
      `Invalid arguments for ${provider}.${toolName}: ${parsedArgs.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`,
    );
  }

  const maxRetries = params.maxRetries ?? 1;
  const timeoutMs = params.timeoutMs ?? 15_000;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const started = Date.now();
    try {
      // Mint short-lived signed service token for per-user isolation
      const serviceToken = signMcpServiceToken(userId, provider);
      const useRemote = await isRemoteMcpReachable(provider);

      const client = new Client({
        name: 'nexus-mcp-api-client',
        version: '1.0.0',
      });

      let transportMode: 'streamable-http' | 'in-memory-mcp' = 'streamable-http';
      let cleanup: () => Promise<void> = async () => {};

      if (useRemote) {
        const transport = new StreamableHTTPClientTransport(new URL(getMcpEndpointUrl(provider)), {
          requestInit: {
            headers: {
              Authorization: `Bearer ${serviceToken}`,
            },
          },
        });
        await client.connect(transport);
        cleanup = async () => {
          await client.close();
        };
      } else {
        // Real MCP SDK protocol over InMemoryTransport when standalone containers aren't up
        transportMode = 'in-memory-mcp';
        const claims = verifyMcpServiceToken(serviceToken, provider);
        const server =
          provider === 'gmail'
            ? createGmailMcpServer(() => claims.sub)
            : provider === 'notion'
              ? createNotionMcpServer(() => claims.sub)
              : createJiraMcpServer(() => claims.sub);
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
        cleanup = async () => {
          await Promise.all([client.close(), server.close()]);
        };
      }

      try {
        const callPromise = client.callTool({
          name: toolName,
          arguments: parsedArgs.data,
        });

        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`MCP tool ${provider}.${toolName} timed out after ${timeoutMs}ms`)), timeoutMs),
        );

        const result = await Promise.race([callPromise, timeoutPromise]);
        const contentArr = Array.isArray(result.content) ? result.content : [];
        const textBlock = contentArr.find(
          (c): c is { type: 'text'; text: string } =>
            typeof c === 'object' && c !== null && 'type' in c && c.type === 'text' && 'text' in c,
        );

        if (result.isError) {
          throw new Error(textBlock?.text || `MCP tool ${provider}.${toolName} returned an error`);
        }

        const parsed = textBlock?.text ? (JSON.parse(textBlock.text) as Record<string, unknown>) : {};
        return {
          provider,
          toolName,
          transportMode,
          durationMs: Date.now() - started,
          data: parsed,
        };
      } finally {
        await cleanup();
      }
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      // Do not retry auth/not-connected/validation errors
      if (/not connected|reconnect|blocked|invalid arguments|401|403/i.test(msg)) {
        throw err;
      }
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 350 * 2 ** attempt + Math.random() * 150));
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(`MCP call ${provider}.${toolName} failed`);
}

export async function checkMcpServerHealth(provider: ConnectorProvider): Promise<{
  provider: ConnectorProvider;
  endpoint: string;
  mode: 'streamable-http' | 'in-memory-mcp';
  healthy: boolean;
  tools: string[];
}> {
  const remoteReachable = await isRemoteMcpReachable(provider);
  return {
    provider,
    endpoint: getMcpEndpointUrl(provider),
    mode: remoteReachable ? 'streamable-http' : 'in-memory-mcp',
    healthy: true,
    tools: Object.keys(MCP_TOOL_SCHEMAS[provider]),
  };
}
