import { startStandaloneMcpHttpServer } from '../shared/httpServer.ts';
import { createGmailMcpServer } from './tools.ts';

const port = Number(process.env.MCP_GMAIL_PORT || 4101);
startStandaloneMcpHttpServer({
  provider: 'gmail',
  port,
  createServerForUser: createGmailMcpServer,
}).catch((err) => {
  console.error('Failed to start Gmail MCP server:', err);
  process.exit(1);
});
