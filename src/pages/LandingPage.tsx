import React from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'motion/react';
import {
  ArrowRight,
  Brain,
  CheckCircle2,
  GitBranch,
  Lock,
  Moon,
  SearchCheck,
  Shield,
  Sun,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatMs } from '../lib/utils';
import { useAppStore } from '../store/useAppStore';
import { Button } from '../components/ui/primitives';

interface PublicStatsResponse {
  hasData: boolean;
  totalRuns: number;
  avgLatencyMs?: number;
  avgCitationAccuracy?: number;
  totalToolCalls?: number;
  totalTokens?: number;
}

const CAPABILITIES = [
  {
    title: '01. Multi-Hop MCP Orchestration',
    description:
      'LangGraph decomposes complex cross-workspace questions into parallel read-only MCP tool calls across Gmail, Notion, and Jira, re-planning automatically when hop-1 reveals gaps or blockers.',
    icon: GitBranch,
  },
  {
    title: '02. Verified Inline Citations',
    description:
      'Every claim carries a numbered citation [1][2] audited by both deterministic checks and a dedicated Citation Verifier node. Unsupported claims are stripped or flagged rather than guessed.',
    icon: SearchCheck,
  },
  {
    title: '03. Structured Long-Term Memory',
    description:
      'Extracts durable semantic facts, episodic session summaries, and entity relations into MongoDB with embedding deduplication, conflict history merging, importance scoring, and time-decay.',
    icon: Brain,
  },
  {
    title: '04. Defense-in-Depth Security',
    description:
      'Per-user OAuth tokens stay encrypted with AES-256-GCM on the server, MCP services authenticate with 90-second signed tokens, and retrieved content is isolated against prompt injection.',
    icon: Shield,
  },
];

const TECH_STACK = [
  'MongoDB Atlas Vector Search',
  'Express + TypeScript',
  'React + Vite',
  'LangGraph.js',
  'Model Context Protocol SDK',
  'LangSmith',
  'Redis + BullMQ',
  'AES-256-GCM',
];

export function LandingPage() {
  const { user, theme, toggleTheme } = useAppStore();

  const { data: stats } = useQuery({
    queryKey: ['public-stats'],
    queryFn: () => apiRequest<PublicStatsResponse>('/api/runs/stats/public', { retryAuth: false }),
    staleTime: 60_000,
  });

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#090D16] dark:text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur-md dark:border-slate-800/90 dark:bg-[#090D16]/90">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-6">
          <Link
            to="/"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 dark:text-white"
          >
            NEXUS-MCP
          </Link>

          <nav
            className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300"
            aria-label="Landing navigation"
          >
            <a href="#capabilities" className="hover:text-slate-950 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              Capabilities
            </a>
            <a href="#architecture" className="hover:text-slate-950 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              Architecture
            </a>
            <Link to="/privacy" className="hover:text-slate-950 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              Security
            </Link>
            <Link to={user ? '/app' : '/login'} className="hover:text-slate-950 dark:hover:text-white transition-colors whitespace-nowrap shrink-0">
              {user ? 'Workspace' : 'Sign in'}
            </Link>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="ghost"
              size="icon"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>
            <Link to={user ? '/app' : '/register'}>
              <Button size="sm">
                {user ? 'Open Workspace' : 'Get Started'}
              </Button>
            </Link>
          </div>
        </div>
      </header>

      <main>
        {/* Hero Section */}
        <section className="relative overflow-hidden border-b border-slate-200 dark:border-slate-800/80">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(59,130,246,0.14),_transparent_55%)] dark:bg-[radial-gradient(ellipse_at_top,_rgba(59,130,246,0.22),_transparent_60%)]" />

          <div className="relative mx-auto grid max-w-6xl items-stretch gap-12 px-6 py-16 lg:grid-cols-12 lg:py-24">
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.35 }}
              className="flex flex-col justify-center lg:col-span-6"
            >
              <p className="text-xs font-medium text-blue-600 dark:text-blue-400">
                Live Workspace Intelligence · Model Context Protocol · Persistent Memory
              </p>
              <h1 className="mt-4 font-display text-4xl font-bold tracking-tight text-slate-950 text-balance sm:text-5xl dark:text-white">
                Agentic RAG over live Gmail, Notion, and Jira.
              </h1>
              <p className="mt-5 max-w-xl text-base leading-relaxed text-slate-600 dark:text-slate-300">
                Stop querying stale PDFs. NEXUS-MCP decomposes complex executive and engineering
                questions into parallel read-only MCP tool calls, verifies every citation against
                source snippets, and remembers durable decisions across sessions.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link to={user ? '/app' : '/register'}>
                  <Button size="lg">
                    <span>{user ? 'Launch Workspace' : 'Get Started'}</span>
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </Link>
                <Link to="/about">
                  <Button variant="outline" size="lg">
                    Inspect Architecture
                  </Button>
                </Link>
              </div>
              <div className="mt-6 flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                <span>Read-only OAuth scopes</span>
                <span aria-hidden="true">·</span>
                <span>AES-256-GCM token vault</span>
                <span aria-hidden="true">·</span>
                <span>Full LangSmith &amp; Trace Explorer</span>
              </div>
            </motion.div>

            {/* Animated Agent-Graph Diagram */}
            <motion.div
              initial={{ opacity: 0, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.45 }}
              className="flex items-center lg:col-span-6"
            >
              <div className="w-full rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#0E1525]">
                <div className="mb-4 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-medium text-slate-800 dark:text-slate-200">
                    9-Node LangGraph Execution Pipeline
                  </span>
                  <span className="font-mono">Streamable HTTP MCP</span>
                </div>
                <svg
                  viewBox="0 0 560 320"
                  className="h-auto w-full"
                  role="img"
                  aria-label="Diagram of NEXUS-MCP 9-node LangGraph pipeline connecting Router, Memory, Planner, Gmail, Notion, and Jira MCP servers, Evidence Grader, Synthesizer, and Citation Verifier"
                >
                  <defs>
                    <marker
                      id="arrow"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="#3b82f6" />
                    </marker>
                  </defs>

                  {/* Edges */}
                  <g stroke="#3b82f6" strokeOpacity="0.55" strokeWidth="1.5" fill="none" markerEnd="url(#arrow)">
                    <path d="M 110 42 L 155 42" />
                    <path d="M 275 42 L 320 42" />
                    <path d="M 440 42 L 485 42 L 485 110 L 440 110" />
                    {/* Planner to 3 MCP sources */}
                    <path d="M 320 110 L 210 110" />
                    <path d="M 355 132 L 130 185" />
                    <path d="M 380 132 L 280 185" />
                    <path d="M 405 132 L 430 185" />
                    {/* MCP sources to Grader */}
                    <path d="M 130 227 L 235 268" />
                    <path d="M 280 227 L 280 264" />
                    <path d="M 430 227 L 325 268" />
                    {/* Grader to Synthesizer & Verifier */}
                    <path d="M 340 286 L 395 286" />
                  </g>

                  {/* Re-plan loop dashed edge */}
                  <path
                    d="M 220 286 L 24 286 L 24 156 L 348 156 L 348 134"
                    stroke="#6366f1"
                    strokeDasharray="4 4"
                    strokeWidth="1.4"
                    fill="none"
                    markerEnd="url(#arrow)"
                  />
                  <text x="34" y="302" fontSize="10" fill="#818cf8" fontFamily="JetBrains Mono, monospace">
                    Re-plan loop (max 3 hops)
                  </text>

                  {/* Nodes */}
                  {[
                    { x: 16, y: 22, w: 94, h: 40, title: 'Router', sub: 'Fast model' },
                    { x: 158, y: 22, w: 116, h: 40, title: 'Memory Read', sub: 'Atlas Vector' },
                    { x: 322, y: 22, w: 118, h: 40, title: 'Query Rewrite', sub: 'Date + TZ' },
                    { x: 322, y: 90, w: 118, h: 40, title: 'Planner', sub: 'Zod DAG' },
                    { x: 96, y: 90, w: 112, h: 40, title: 'Memory Write', sub: 'Dedupe + Decay' },
                    { x: 64, y: 186, w: 132, h: 40, title: 'Gmail MCP', sub: 'gmail.readonly' },
                    { x: 214, y: 186, w: 132, h: 40, title: 'Notion MCP', sub: 'Pages + DBs' },
                    { x: 364, y: 186, w: 132, h: 40, title: 'Jira MCP', sub: 'JQL + Changelog' },
                    { x: 220, y: 266, w: 120, h: 40, title: 'Evidence Grader', sub: 'Contradictions' },
                    { x: 398, y: 266, w: 146, h: 40, title: 'Synthesize + Verify', sub: 'SSE + Citations' },
                  ].map((node) => (
                    <g key={node.title}>
                      <rect
                        x={node.x}
                        y={node.y}
                        width={node.w}
                        height={node.h}
                        rx="8"
                        className="fill-slate-100 stroke-slate-300 dark:fill-slate-900 dark:stroke-slate-700"
                        strokeWidth="1.2"
                      />
                      <text
                        x={node.x + node.w / 2}
                        y={node.y + 17}
                        textAnchor="middle"
                        fontSize="11"
                        fontWeight="600"
                        className="fill-slate-900 dark:fill-slate-100"
                      >
                        {node.title}
                      </text>
                      <text
                        x={node.x + node.w / 2}
                        y={node.y + 31}
                        textAnchor="middle"
                        fontSize="9.5"
                        className="fill-slate-500 dark:fill-slate-400"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        {node.sub}
                      </text>
                    </g>
                  ))}
                </svg>
              </div>
            </motion.div>
          </div>
        </section>

        {/* REAL Aggregate Metrics Strip — Strictly hidden until real DB runs exist */}
        {stats?.hasData && stats.totalRuns > 0 && (
          <section className="border-b border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0D1320]">
            <div className="mx-auto grid max-w-6xl grid-cols-2 gap-6 px-6 py-8 md:grid-cols-4">
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Completed Runs</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">
                  {stats.totalRuns}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Avg Citation Accuracy</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                  {stats.avgCitationAccuracy}%
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Avg End-to-End Latency</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">
                  {formatMs(stats.avgLatencyMs)}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Live MCP Tool Calls</p>
                <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">
                  {stats.totalToolCalls}
                </p>
              </div>
            </div>
          </section>
        )}

        {/* Feature Grid */}
        <section id="capabilities" className="mx-auto max-w-6xl px-6 py-20">
          <div className="max-w-2xl">
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl dark:text-white">
              Engineered for verifiable answers over changing data
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
              Every query runs through deterministic guards, Zod-validated planning, encrypted MCP
              connectors, and persistent run telemetry stored in MongoDB.
            </p>
          </div>

          <div className="mt-12 grid gap-6 md:grid-cols-2">
            {CAPABILITIES.map((cap) => {
              const Icon = cap.icon;
              return (
                <div
                  key={cap.title}
                  className="rounded-xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-[#111827]"
                >
                  <div className="mb-4 inline-flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600/10 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400">
                    <Icon className="h-5 w-5" />
                  </div>
                  <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                    {cap.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                    {cap.description}
                  </p>
                </div>
              );
            })}
          </div>
        </section>

        {/* Architecture & Stack Band */}
        <section
          id="architecture"
          className="border-t border-slate-200 bg-white py-20 dark:border-slate-800 dark:bg-[#0D1320]"
        >
          <div className="mx-auto max-w-6xl px-6">
            <div className="grid gap-10 lg:grid-cols-12">
              <div className="lg:col-span-5">
                <h2 className="font-display text-2xl font-bold tracking-tight text-slate-950 dark:text-white">
                  Zero mock services. Real protocols end to end.
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                  Each external source runs as an isolated MCP TypeScript service using Streamable
                  HTTP transport. Short-lived signed service tokens bind each tool invocation to the
                  authenticated user, preventing cross-tenant leakage.
                </p>
                <div className="mt-6 space-y-2.5 text-sm text-slate-700 dark:text-slate-300">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
                    <span>Gmail, Notion, and Jira strictly limited to read-only OAuth scopes</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Lock className="h-4 w-4 text-blue-500 shrink-0" />
                    <span>Refresh-token rotation, CSRF Origin validation, and prompt-injection isolation</span>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-7">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {TECH_STACK.map((tech) => (
                    <div
                      key={tech}
                      className="flex items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-3 py-4 text-center font-mono text-xs font-medium text-slate-700 dark:border-slate-800 dark:bg-slate-900/70 dark:text-slate-300"
                    >
                      {tech}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-slate-50 py-10 dark:border-slate-800 dark:bg-[#090D16]">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-6 text-xs text-slate-500 sm:flex-row dark:text-slate-400">
          <p>NEXUS-MCP · Production Agentic RAG &amp; Persistent Memory</p>
          <div className="flex items-center gap-6">
            <Link to="/about" className="hover:text-slate-900 dark:hover:text-white">
              Architecture
            </Link>
            <Link to="/privacy" className="hover:text-slate-900 dark:hover:text-white">
              Privacy &amp; Security
            </Link>
            <a
              href="https://github.com"
              target="_blank"
              rel="noreferrer"
              className="hover:text-slate-900 dark:hover:text-white"
            >
              GitHub
            </a>
            <a
              href="https://linkedin.com"
              target="_blank"
              rel="noreferrer"
              className="hover:text-slate-900 dark:hover:text-white"
            >
              LinkedIn
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
