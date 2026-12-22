# NEXUS-MCP — Live Demo Script & Portfolio Assets

## 2-Minute Live Demo Script

1. **0:00–0:20 — Landing & Architecture**: Show the landing page (`/`) and explain the problem: static PDF RAG goes stale immediately, while real engineering decisions live across Gmail threads, Notion specs, and Jira issues.
2. **0:20–0:45 — Live OAuth Connectors (`/connectors`)**: Show the read-only OAuth badges (`gmail.readonly`, Notion read-only, `read:jira-work`), encrypted token storage, and live MCP health checks.
3. **0:45–1:25 — Multi-Hop Live Query (`/app`)**: Ask: *"Which Jira tickets for Project X are blocked, and what do the related emails and Notion specs say about the launch risks?"*
   - Watch the **Thinking Timeline** stream live SSE events: `plan.created` -> parallel `tool.started` (Jira + Gmail + Notion) -> `evidence.graded` -> streamed answer with clickable inline `[1][2]` citations.
   - Click `[1]` to open the **Evidence Drawer** with exact source quote, timestamp, and deep link back to Jira/Gmail/Notion.
4. **1:25–1:45 — Agent Graph & Trace Explorer (`/graph`, `/traces`)**: Inspect the React Flow execution graph and step-by-step latency, token, cost, and citation-verifier trace.
5. **1:45–2:00 — Persistent Memory & Evals (`/memory`, `/evals`)**: Start a new chat session and ask *"What did we decide about the pricing page?"* — show the recalled semantic memory with conflict history (Week 2 `$29/seat` superseding Week 1 `$49/seat`), then show real citation accuracy & groundedness metrics in `/evals`.

---

## Resume Bullet Points

- Architected **NEXUS-MCP**, a full-stack TypeScript (MongoDB, Express, React, Node.js) agentic RAG system querying live Gmail, Notion, and Jira workspaces through 3 standalone read-only **Model Context Protocol (MCP)** Streamable HTTP servers.
- Built a 9-node **LangGraph.js** multi-hop agent (`router -> memoryRetrieve -> queryRewrite -> planner -> parallel toolExecutor -> evidenceGrader -> synthesizer -> citationVerifier -> memoryWrite`) with SSE streaming, bounded re-planning, and deterministic + LLM citation verification.
- Engineered structured short-term and long-term **MongoDB Atlas Vector Search** memory with cosine deduplication (`>= 0.86`), conflict-preserving fact history, importance scoring, and exponential time-decay.
- Hardened security end-to-end with AES-256-GCM OAuth token encryption (with key rotation), 90s HMAC-signed MCP service tokens, prompt-injection framing (`<untrusted_evidence>`), httpOnly rotating refresh tokens, and **LangSmith** tracing with PII/secret redaction.

---

## LinkedIn Launch Post Draft

> Most RAG demos stop at static PDFs. Real team knowledge changes every hour across Gmail threads, Notion docs, and Jira issues.
>
> I just built **NEXUS-MCP** — a production-grade TypeScript agentic RAG platform powered by **Model Context Protocol (MCP)**, **LangGraph.js**, and **MongoDB Atlas Vector Search**:
>
> - 3 standalone read-only MCP servers wrapping live Gmail, Notion, and Jira APIs
> - Multi-hop query decomposition with parallel tool execution, evidence grading, and numbered inline citations `[1][2]`
> - Structured long-term memory (semantic, episodic, entity) with vector deduplication, conflict history, and time-decay
> - Full LangSmith + in-app Trace Explorer, React Flow execution graph, and a workspace-derived eval harness tracking citation accuracy, groundedness, latency, and cost
>
> Zero mocks, strict security boundaries (AES-256-GCM tokens, prompt-injection framing, read-only OAuth scopes), and real metrics computed from every run.
