export const openApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'NEXUS-MCP API',
    version: '1.0.0',
    description:
      'Production API for NEXUS-MCP: Agentic RAG over Live Gmail, Notion & Jira Data via MCP + Structured Long-Term Memory + Evaluation Harness.',
  },
  servers: [{ url: '/api' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      cookieAuth: { type: 'apiKey', in: 'cookie', name: 'nexus_access_token' },
    },
  },
  paths: {
    '/health': { get: { summary: 'Liveness probe', responses: { '200': { description: 'OK' } } } },
    '/ready': {
      get: {
        summary: 'Readiness probe with credential setup checklist',
        responses: { '200': { description: 'Ready status and checklist' } },
      },
    },
    '/auth/register': { post: { summary: 'Register a new user account' } },
    '/auth/login': { post: { summary: 'Authenticate and issue httpOnly JWT cookies + refresh rotation' } },
    '/auth/refresh': { post: { summary: 'Rotate refresh token and issue fresh access token' } },
    '/auth/logout': { post: { summary: 'Revoke refresh token family and clear cookies' } },
    '/auth/forgot': { post: { summary: 'Generate password reset token' } },
    '/auth/reset': { post: { summary: 'Reset password using valid token' } },
    '/auth/me': { get: { summary: 'Fetch authenticated user profile' } },
    '/connectors': { get: { summary: 'List Gmail, Notion, and Jira connectors with real status & scopes' } },
    '/connectors/{provider}/oauth/start': {
      get: { summary: 'Initiate PKCE + CSRF-bound read-only OAuth 2.0 flow for provider' },
    },
    '/connectors/{provider}/disconnect': {
      post: { summary: 'Revoke OAuth token at provider and delete encrypted credentials' },
    },
    '/connectors/{provider}/health': { get: { summary: 'Live health probe to provider MCP server' } },
    '/connectors/{provider}/test-query': {
      post: { summary: 'Run a real read-only MCP tool query against the connected provider' },
    },
    '/sessions': {
      get: { summary: 'List user investigation sessions' },
      post: { summary: 'Create a new session' },
    },
    '/sessions/{id}': {
      get: { summary: 'Fetch session messages and evidence' },
      delete: { summary: 'Delete a session and its messages' },
    },
    '/chat/stream': {
      post: { summary: 'Stream LangGraph multi-hop agent run over typed Server-Sent Events (SSE)' },
    },
    '/runs': { get: { summary: 'List persisted agent runs with real latency, token, and cost metrics' } },
    '/runs/{id}': {
      get: { summary: 'Inspect complete run waterfall steps, tool calls, evidence, and LangSmith link' },
    },
    '/memories': {
      get: { summary: 'List typed long-term memories (semantic, episodic, entity)' },
    },
    '/memories/search': { post: { summary: 'Semantic vector search over long-term memories' } },
    '/memories/{id}': {
      patch: { summary: 'Edit, re-score, or pin/unpin a memory' },
      delete: { summary: 'Delete a long-term memory' },
    },
    '/evals/cases': {
      get: { summary: 'List golden evaluation cases' },
      post: { summary: 'Create an evaluation case' },
    },
    '/evals/generate-from-workspace': {
      post: { summary: 'Generate golden eval cases from real connected workspace data' },
    },
    '/evals/run': { post: { summary: 'Execute golden evaluation harness and persist metrics' } },
    '/evals/results': { get: { summary: 'List historical evaluation runs and trends' } },
    '/settings': {
      get: { summary: 'Read active server-side LLM routing config and user spend metrics' },
      patch: { summary: 'Update timezone or PII redaction preferences' },
    },
    '/account/export': { get: { summary: 'Export all user data (sessions, memories, runs, evals) as JSON' } },
    '/account': { delete: { summary: 'Permanently delete user account, encrypted tokens, and all records' } },
  },
};
