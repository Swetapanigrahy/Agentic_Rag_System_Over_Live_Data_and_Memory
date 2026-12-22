import { startStandaloneMcpHttpServer } from '../shared/httpServer.ts';
import { createNotionMcpServer } from './tools.ts';

const port = Number(process.env.MCP_NOTION_PORT || 4102);
startStandaloneMcpHttpServer({
  provider: 'notion',
  port,
  createServerForUser: createNotionMcpServer,
}).catch((err) => {
  console.error('Failed to start Notion MCP server:', err);
  process.exit(1);
});
