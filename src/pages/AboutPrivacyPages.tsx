import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Lock, ShieldCheck } from 'lucide-react';
import { Button, Surface } from '../components/ui/primitives';

export function AboutPage() {
  return (
    <div className="mx-auto max-w-5xl space-y-8 px-4 py-8 sm:px-6">
      <div>
        <h1 className="font-display text-3xl font-bold text-slate-950 dark:text-white">
          System Architecture &amp; Design Decisions
        </h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
          How NEXUS-MCP queries live SaaS workspaces safely with multi-hop reasoning, verifiable
          citations, and structured long-term memory.
        </p>
      </div>

      <Surface className="p-6">
        <h2 className="font-display text-lg font-semibold text-slate-950 dark:text-white">
          End-to-End Request Flow
        </h2>
        <pre className="mt-4 overflow-x-auto rounded-lg bg-slate-100 p-4 font-mono text-xs leading-relaxed text-slate-800 dark:bg-slate-950 dark:text-slate-200">
{`Browser (React + SSE + AbortController)
   │  POST /api/chat/stream  (JWT httpOnly cookie / Bearer + Origin CSRF check)
   ▼
Express API Server (Zod Validation · Helmet · Rate Limit · Pino Request-ID)
   │
   ▼
LangGraph.js 9-Node StateGraph
   ├─ 1. Router (LLM_MODEL_FAST) ──► chit_chat ─┐
   ├─ 2. MemoryRetrieve (Atlas Vector + Decay) ─┼─► memory_only ─┐
   ├─ 3. QueryRewrite (Date + Timezone + Pronouns)               │
   ├─ 4. Planner (LLM_MODEL_SMART · Zod Sub-Question DAG)        │
   ├─ 5. ToolExecutor (Parallel Waves · Allow-Listed Read-Only)  │
   │        │  90s Signed HMAC Service Token (per-user sub)      │
   │        ├──► MCP Gmail  (Streamable HTTP · gmail.readonly)   │
   │        ├──► MCP Notion (Streamable HTTP · read_content)     │
   │        └──► MCP Jira   (Streamable HTTP · read:jira-work)   │
   ├─ 6. EvidenceGrader (Relevance · Contradictions · Re-plan ≤3)│
   ├─ 7. Synthesizer (Streaming SSE · Inline Citations [1][2]) ◄─┘
   ├─ 8. CitationVerifier (Deterministic + LLM Claim-vs-Snippet)
   └─ 9. MemoryWrite (Dedupe · Conflict History Merge · Decay)
   │
   ▼
MongoDB (Runs, Steps, ToolCalls, Evidence, Memories, Encrypted Connectors) + LangSmith`}
        </pre>
      </Surface>

      <div className="grid gap-6 md:grid-cols-2">
        <Surface className="p-6">
          <h3 className="font-display text-base font-semibold text-slate-950 dark:text-white">
            Key Engineering Trade-Offs
          </h3>
          <ul className="mt-3 space-y-2.5 text-sm text-slate-600 dark:text-slate-400">
            <li>
              <strong className="text-slate-900 dark:text-slate-100">Live MCP over static ingestion:</strong>{' '}
              Fetching at question time guarantees zero-staleness answers on fast-moving Jira sprints
              and inbox threads, while optional BullMQ incremental indexing accelerates semantic
              discovery with <code className="font-mono text-xs">sourceUpdatedAt</code> checks.
            </li>
            <li>
              <strong className="text-slate-900 dark:text-slate-100">Dual-tier model routing:</strong>{' '}
              Routing, query rewriting, grading, and memory extraction run on{' '}
              <code className="font-mono text-xs">LLM_MODEL_FAST</code> to cut latency and spend,
              reserving <code className="font-mono text-xs">LLM_MODEL_SMART</code> for planning,
              synthesis, and citation verification.
            </li>
            <li>
              <strong className="text-slate-900 dark:text-slate-100">Structured memory over chat dumps:</strong>{' '}
              Storing typed semantic, episodic, and entity facts with cosine deduplication and
              conflict history prevents context bloat and stale preference drift.
            </li>
          </ul>
        </Surface>

        <Surface className="p-6">
          <h3 className="flex items-center gap-2 font-display text-base font-semibold text-slate-950 dark:text-white">
            <Lock className="h-4 w-4 text-blue-500" />
            <span>Security Model</span>
          </h3>
          <ul className="mt-3 space-y-2.5 text-sm text-slate-600 dark:text-slate-400">
            <li>
              <strong className="text-slate-900 dark:text-slate-100">Encrypted OAuth Vault:</strong>{' '}
              User access and refresh tokens are encrypted with AES-256-GCM using a server-only key
              with rotation fallback; tokens never reach the browser, logs, or LangSmith.
            </li>
            <li>
              <strong className="text-slate-900 dark:text-slate-100">Prompt-Injection Isolation:</strong>{' '}
              All retrieved snippets are scanned for instruction-hijacking patterns, wrapped in{' '}
              <code className="font-mono text-xs">&lt;untrusted_evidence&gt;</code> tags, and the
              MCP client strictly blocks any non-allow-listed or write tool.
            </li>
            <li>
              <strong className="text-slate-900 dark:text-slate-100">Tenant Isolation:</strong>{' '}
              Every Mongoose query filters by authenticated <code className="font-mono text-xs">userId</code>,
              and MCP services verify short-lived signed service tokens scoped to a single user.
            </li>
          </ul>
        </Surface>
      </div>
    </div>
  );
}

export function PrivacyPage() {
  return (
    <div className="min-h-screen bg-slate-50 px-4 py-12 text-slate-900 dark:bg-[#090D16] dark:text-slate-100">
      <div className="mx-auto max-w-3xl space-y-6">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to NEXUS-MCP</span>
        </Link>

        <div className="flex items-center gap-3">
          <ShieldCheck className="h-7 w-7 text-blue-600 dark:text-blue-400" />
          <h1 className="font-display text-3xl font-bold text-slate-950 dark:text-white">
            Privacy &amp; Data Disclosure
          </h1>
        </div>

        <Surface className="space-y-4 p-6 text-sm leading-relaxed text-slate-700 dark:text-slate-300">
          <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
            1. Exactly What Data Is Read
          </h2>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>
              <strong>Gmail (gmail.readonly):</strong> Reads message headers, plain-text/HTML MIME
              bodies, threads, and labels matching your queries. Cannot send, draft, or delete mail.
            </li>
            <li>
              <strong>Notion (read_content):</strong> Reads pages and databases you explicitly share
              with the NEXUS-MCP OAuth integration, plus last-edited metadata.
            </li>
            <li>
              <strong>Jira (read:jira-work, read:jira-user, offline_access):</strong> Reads
              projects, issues, comments, sprints, and changelogs. Cannot edit or transition tickets.
            </li>
          </ul>

          <h2 className="pt-2 font-display text-base font-semibold text-slate-950 dark:text-white">
            2. Exactly What Data Is Stored
          </h2>
          <ul className="list-disc space-y-1.5 pl-5">
            <li>OAuth access/refresh tokens encrypted at rest using AES-256-GCM.</li>
            <li>Your investigation sessions, chat messages, run traces, and cited evidence snippets.</li>
            <li>
              Extracted long-term memories (viewable, editable, pinnable, and deletable at any time
              in Memory Center).
            </li>
            <li>
              Secrets and raw OAuth tokens are never logged, never sent to the browser, and redacted
              before any LangSmith trace export.
            </li>
          </ul>

          <h2 className="pt-2 font-display text-base font-semibold text-slate-950 dark:text-white">
            3. Revocation &amp; Permanent Deletion
          </h2>
          <p>
            Clicking <strong>Disconnect</strong> on any connector immediately revokes the OAuth
            token at the provider (where supported) and deletes the encrypted credentials from
            MongoDB. Clicking <strong>Delete Account &amp; All Data</strong> in Settings permanently
            purges every record linked to your account.
          </p>
        </Surface>
      </div>
    </div>
  );
}

export function NotFoundPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-50 px-4 text-center dark:bg-[#090D16]">
      <p className="font-mono text-sm font-semibold text-blue-600 dark:text-blue-400">404</p>
      <h1 className="mt-2 font-display text-3xl font-bold text-slate-950 dark:text-white">
        Page not found
      </h1>
      <p className="mt-2 max-w-md text-sm text-slate-600 dark:text-slate-400">
        The route you requested does not exist in NEXUS-MCP.
      </p>
      <div className="mt-6 flex gap-3">
        <Link to="/">
          <Button variant="secondary">Landing Page</Button>
        </Link>
        <Link to="/app">
          <Button>Open Workspace</Button>
        </Link>
      </div>
    </div>
  );
}
