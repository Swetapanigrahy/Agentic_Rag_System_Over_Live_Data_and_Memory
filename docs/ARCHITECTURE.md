# NEXUS-MCP Architecture

## System Overview

NEXUS-MCP is a full-stack TypeScript agentic RAG platform that answers complex, multi-hop questions across **live** Gmail, Notion, and Jira data via Model Context Protocol (MCP) servers, backed by structured short-term and long-term MongoDB memory and full LangSmith + in-app observability.

```mermaid
flowchart LR
  subgraph Client["React + Vite Client (/src)"]
    UI["Chat Workspace / Thinking Timeline / Evidence Drawer"]
    GraphUI["Agent Graph (React Flow)"]
    MemUI["Memory Center"]
    TraceUI["Trace Explorer"]
    EvalUI["Evals & Benchmarks (Recharts)"]
  end

  subgraph Server["Express + LangGraph Server (/server)"]
    Auth["JWT Cookie Auth + CSRF + Rate Limiter"]
    SSE["SSE Stream Controller"]
    LG["9-Node LangGraph.js Agent"]
    MemSvc["Memory Service (Vector + Time-Decay + Merge)"]
    MCPClient["MCP Client (Read-Only Allow-List + 90s Signed Token)"]
    LLM["Provider Registry (Gemini / OpenAI / Anthropic) + Circuit Breaker"]
    EvalSvc["Eval Harness & LLM-as-Judge"]
    Jobs["BullMQ Workers (Incremental Sync & Token Refresh)"]
  end

  subgraph MCP["Standalone Real MCP Servers (/mcp-servers)"]
    GmailMCP["Gmail MCP (:4101) — gmail.readonly"]
    NotionMCP["Notion MCP (:4102) — read-only"]
    JiraMCP["Jira MCP (:4103) — read:jira-work"]
  end

  subgraph Infra["Persistence & Observability"]
    Mongo["MongoDB Atlas + Vector Search"]
    Redis["Redis (BullMQ + Rate Limits)"]
    LS["LangSmith Traces (Redacted)"]
  end

  UI <-->|HTTPS + SSE| Auth --> SSE --> LG
  GraphUI & MemUI & TraceUI & EvalUI <-->|REST API| Auth
  LG --> MemSvc --> Mongo
  LG --> LLM
  LG --> MCPClient
  LG --> LS
  MCPClient -->|Streamable HTTP| GmailMCP & NotionMCP & JiraMCP
  GmailMCP -->|OAuth2| GmailAPI["Gmail REST API"]
  NotionMCP -->|OAuth2| NotionAPI["Notion REST API"]
  JiraMCP -->|OAuth2 3LO| JiraAPI["Atlassian Jira Cloud REST API"]
  Jobs --> Redis
  Jobs --> Mongo
```

## 9-Node LangGraph.js Execution Pipeline

1. **Router** (`router`): Classifies the user's question (`memory_only`, `single_source`, `multi_hop`, or `general_clarification`), detects connected tools, and sets the token/cost budget.
2. **Memory Retriever** (`memoryRetrieve`): Embeds the query, retrieves relevant semantic, episodic, and entity memories from MongoDB (Atlas `$vectorSearch` with exact cosine fallback), applies exponential time-decay and importance weighting, and records which memories were used.
3. **Query Rewriter** (`queryRewrite`): Resolves pronouns and implicit references ("last week's pricing decision", "that blocked ticket") using session rolling summary + recalled memories.
4. **Planner** (`planner`): Decomposes complex queries into 1–5 concrete sub-questions, maps each to an explicit read-only MCP tool + Zod-validated arguments, and separates parallel hop-1 calls from dependent hop-2 calls.
5. **Tool Executor** (`toolExecutor`): Runs independent tool calls in parallel (`Promise.allSettled`) with per-tool timeouts, bounded retries, prompt-injection scanning, `<untrusted_evidence>` XML framing, and snippet-length caps.
6. **Evidence Grader** (`evidenceGrader`): Scores whether the collected evidence answers every sub-question. If coverage is insufficient and `replanCount < 3`, routes conditionally back to `planner` with follow-up gaps for hop-2/hop-3 refinement.
7. **Synthesizer** (`synthesizer`): Streams the grounded answer token-by-token over SSE (`answer.delta`) with numbered inline citations `[1][2]`, never inventing facts outside verified evidence.
8. **Citation Verifier** (`citationVerifier`): Deterministically validates every `[N]` index against stored evidence items and runs a strict faithfulness audit to flag/correct any unsupported claims.
9. **Memory Writer** (`memoryWrite`): Extracts durable semantic facts, episodic session summaries, and entities; embeds and deduplicates via cosine similarity (`>= 0.86`); merges conflicting facts while keeping superseded values in `history[]`; updates session rolling summary.

## Security Model

- **Read-Only Connector Scopes**: Gmail (`gmail.readonly`), Notion read-only integration, Jira (`read:jira-work`, `read:jira-user`, `offline_access`). No write/delete/send tools exist in the MCP tool allow-list.
- **Encryption at Rest**: OAuth access and refresh tokens are encrypted with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`) with seamless rotation fallback (`TOKEN_ENCRYPTION_KEY_PREVIOUS`).
- **Short-Lived MCP Service Tokens**: The backend signs a 90-second HMAC JWT (`MCP_SERVICE_SECRET`) scoped to `userId`, `provider`, and `runId` on every MCP invocation; OAuth tokens never touch the browser, logs, or LangSmith traces.
- **Prompt-Injection Defense**: Every external snippet is scanned by `scanForPromptInjection()`, wrapped inside `<untrusted_evidence>` tags, and accompanied by strict system instructions forbidding untrusted content from modifying plans or revealing secrets.
- **Auth & Abuse Protection**: Bcrypt password hashing, httpOnly `SameSite` JWT access/refresh cookies with refresh-token rotation + reuse revocation, Origin CSRF enforcement, Helmet CSP, NoSQL operator stripping, Zod validation on every route, per-user rate limiting, and per-run token/cost circuit breakers.

## Key Engineering Trade-Offs

- **Streamable HTTP MCP + In-Process SDK Transport Fallback**: Each MCP server runs as an independent Streamable HTTP service (`:4101–:4103`) in Docker/production. In single-container local environments where separate MCP ports are not spawned, the MCP client uses the official `@modelcontextprotocol/sdk` `InMemoryTransport` directly against the exact same real MCP server handlers (still making real HTTPS API calls to Gmail/Notion/Jira).
- **Atlas `$vectorSearch` with Cosine Fallback**: Queries execute MongoDB Atlas `$vectorSearch` when running on Atlas or `mongodb/mongodb-atlas-local`, and gracefully fall back to exact in-process cosine similarity over user-scoped embedded vectors if the search index is still building or running on an embedded local `mongod`.
- **No Fake Fallback Data**: Missing OAuth credentials or unconfigured providers surface clear, actionable error states instead of fabricating responses.
