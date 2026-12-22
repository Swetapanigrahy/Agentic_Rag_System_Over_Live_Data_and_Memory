# NEXUS-MCP: Agentic RAG over Live Data & Memory

[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![LangGraph.js](https://img.shields.io/badge/LangGraph.js-Multi--Hop%20Agent-1C3C3C)](https://langchain-ai.github.io/langgraphjs/)
[![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-0F172A)](https://modelcontextprotocol.io/)
[![MongoDB](https://img.shields.io/badge/MongoDB-Atlas%20Vector%20Search-47A248?logo=mongodb&logoColor=white)](https://www.mongodb.com/)
[![License](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)

An end-to-end production AI agent that answers complex, multi-hop questions by querying **live Gmail, Notion, and Jira workspaces** via Model Context Protocol (MCP) connectors - backed by structured short-term & long-term MongoDB memory, LangSmith observability, and a workspace-derived evaluation harness.

## Architecture

```mermaid
flowchart TD
  User["User Question"] --> Router["1. Router"]
  Router --> MemRet["2. Memory Retrieve (Atlas Vector Search + Time-Decay)"]
  MemRet --> Rewrite["3. Query Rewrite"]
  Rewrite --> Planner["4. Multi-Hop Planner"]
  Planner --> Exec["5. Parallel MCP Tool Executor (Gmail / Notion / Jira)"]
  Exec --> Grader["6. Evidence Grader"]
  Grader -->|Insufficient & hops < 3| Planner
  Grader -->|Sufficient| Synth["7. Grounded Synthesizer (SSE Streaming)"]
  Synth --> Verify["8. Citation Verifier [1][2]"]
  Verify --> MemWrite["9. Memory Writer (Dedupe + Conflict History)"]
```

## Key Capabilities

- **Live Multi-Hop MCP Execution**: Three standalone read-only MCP servers (`/mcp-servers/gmail`, `/mcp-servers/notion`, `/mcp-servers/jira`) wrapping official REST APIs over Streamable HTTP transport.
- **Structured Persistent Memory**: Session working memory + MongoDB semantic, episodic, and entity memories with vector deduplication, conflict history preservation, importance scoring, and time-decay.
- **Grounded Citations & Evidence Drawer**: Inline `[1][2]` citations verified against stored source snippets with deep links back to the exact email thread, Notion page, or Jira issue.
- **Full Observability**: In-app **Trace Explorer**, interactive **React Flow Agent Graph**, and **LangSmith** tracing with automatic secret/PII redaction.
- **Real Workspace Evals**: Build a golden set from your connected workspace and track real citation accuracy, LLM-as-judge groundedness, tool efficiency, p50/p95 latency, and cost per query.

## Repository Structure

```text
.
├── server.ts                  # Express + Vite/SPA entrypoint (port 3000)
├── shared/                    # Shared Zod schemas, SSE event types, pricing math
├── server/src/
│   ├── agent/                 # 9-node LangGraph.js graph & deterministic citation audit
│   ├── ai/                    # Gemini / OpenAI / Anthropic providers, embeddings, circuit breaker, LangSmith
│   ├── config/                # Fail-fast Zod env validation, Pino logger, OpenAPI 3.1 spec
│   ├── db/                    # 13 Mongoose schemas & MongoDB Atlas Vector Search bootstrap
│   ├── evals/                 # Golden-set generator & LLM-as-judge evaluation harness
│   ├── jobs/                  # BullMQ incremental sync & token refresh workers
│   ├── mcp/                   # Official MCP SDK client with strict read-only allow-list
│   ├── memory/                # Vector retrieval, time-decay, deduplication & conflict merge
│   ├── middleware/            # Auth, CSRF, NoSQL sanitizer, audit logging, error handling
│   ├── routes/                # Auth, Connectors, Chat SSE, Traces, Memories, Evals, Settings
│   ├── security/              # AES-256-GCM encryption, JWT rotation, prompt-injection guard
│   └── tests/                 # Unit tests, Supertest integration tests & test-only fixtures
├── mcp-servers/               # Real standalone MCP servers (gmail, notion, jira)
├── src/                       # React + Vite + Tailwind + React Flow + Recharts frontend
├── scripts/                   # Real Notion/Jira sandbox seeder & CI eval runner
├── docs/                      # Architecture, OAuth setup, Deployment, Demo & Portfolio guides
├── Dockerfile & docker-compose.yml
└── .github/workflows/ci.yml
```

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment variables
cp .env.example .env

# 3. Run unit & integration tests
npm test

# 4. Start development server (Express API + React Vite app on http://localhost:3000)
npm run dev

# 5. Optional: run standalone MCP servers locally
npm run mcp:gmail   # :4101
npm run mcp:notion  # :4102
npm run mcp:jira    # :4103

# 6. Optional: full Docker Compose stack (MongoDB Atlas Local + Redis + MCP servers + App)
docker compose up --build
```

## Documentation

- [Architecture & Security Model](docs/ARCHITECTURE.md)
- [Gmail, Notion & Jira OAuth Setup](docs/OAUTH_SETUP.md)
- [Production Deployment & Atlas Vector Search](docs/DEPLOYMENT.md)
- [Live Demo Script & Portfolio Assets](docs/DEMO_AND_PORTFOLIO.md)
