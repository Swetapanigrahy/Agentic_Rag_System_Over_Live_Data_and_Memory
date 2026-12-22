import { startStandaloneMcpHttpServer } from '../shared/httpServer.ts';
import { createJiraMcpServer } from './tools.ts';

const port = Number(process.env.MCP_JIRA_PORT || 4103);
startStandaloneMcpHttpServer({
  provider: 'jira',
  port,
  createServerForUser: createJiraMcpServer,
}).catch((err) => {
  console.error('Failed to start Jira MCP server:', err);
  process.exit(1);
});
