import 'dotenv/config';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { connectDatabase } from '../../server/src/db/connect.ts';
import { verifyMcpServiceToken } from '../../server/src/security/encryption.ts';
import { logger } from '../../server/src/config/logger.ts';
import type { ConnectorProvider } from '../../shared/schemas.ts';

export async function startStandaloneMcpHttpServer(options: {
  provider: ConnectorProvider;
  port: number;
  createServerForUser: (getUserId: () => string) => McpServer;
}): Promise<void> {
  await connectDatabase();

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    res.json({ ok: true, service: `nexus-mcp-${options.provider}`, transport: 'streamable-http' });
  });

  app.post('/mcp', async (req, res) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing signed MCP service token' });
      return;
    }

    let userId: string;
    try {
      const claims = verifyMcpServiceToken(authHeader.slice(7).trim(), options.provider);
      userId = claims.sub;
    } catch {
      res.status(403).json({ error: 'Invalid or expired MCP service token' });
      return;
    }

    const mcpServer = options.createServerForUser(() => userId);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      void transport.close();
      void mcpServer.close();
    });

    try {
      await mcpServer.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      logger.error({ err, provider: options.provider }, 'MCP Streamable HTTP request failed');
      if (!res.headersSent) {
        res.status(500).json({ error: 'MCP execution failure' });
      }
    }
  });

  app.listen(options.port, '0.0.0.0', () => {
    logger.info(
      { provider: options.provider, port: options.port },
      `Standalone ${options.provider} MCP Streamable HTTP server listening`,
    );
  });
}
