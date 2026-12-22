import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams, Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  GitBranch,
  Mail,
  Plus,
  Printer,
  RefreshCw,
  Send,
  ShieldAlert,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Wrench,
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  AgentNodeName,
  AgentPlan,
  CitationVerifierOutput,
  EvidenceItem,
  MemoryType,
  SSEEvent,
} from '../../shared/schemas';
import { apiRequest, streamChatSSE } from '../lib/api';
import { cn, formatDateTime, formatMs, formatUsd, isSafeHttpUrl } from '../lib/utils';
import { useAppStore } from '../store/useAppStore';
import { Button, EmptyState, Skeleton } from '../components/ui/primitives';

interface SessionSummary {
  id: string;
  title: string;
  rollingSummary?: string;
  lastActiveAt: string;
}

interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  runId?: string;
  feedback?: 'up' | 'down' | 'none';
  citations?: Array<{
    citationIndex: number;
    evidenceId: string;
    source: string;
    title: string;
    snippet: string;
    url?: string;
    timestamp?: string;
    relevanceScore: number;
  }>;
  createdAt?: string;
}

interface TimelineStep {
  key: string;
  node: AgentNodeName;
  iteration: number;
  status: 'running' | 'completed';
  durationMs?: number;
  tokens?: number;
  costUsd?: number;
  summary?: string;
  data?: unknown;
}

interface ToolCallLive {
  toolCallId: string;
  source: string;
  toolName: string;
  args: Record<string, unknown>;
  status: 'running' | 'completed' | 'error';
  durationMs?: number;
  resultCount?: number;
  error?: string;
}

interface MemoryUsedItem {
  id: string;
  type: MemoryType;
  content: string;
  importance: number;
  score: number;
}

const NODE_LABELS: Record<AgentNodeName, string> = {
  router: 'Route',
  memoryRetrieve: 'Memory Retrieve',
  queryRewrite: 'Query Rewrite',
  planner: 'Plan',
  toolExecutor: 'Tool Calls',
  evidenceGrader: 'Grade Evidence',
  synthesizer: 'Synthesize',
  citationVerifier: 'Verify Citations',
  memoryWrite: 'Memory Write',
};

function SourceIcon({ source }: { source: string }) {
  if (source === 'gmail') return <Mail className="h-3.5 w-3.5 text-red-500 shrink-0" />;
  if (source === 'notion') return <FileText className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300 shrink-0" />;
  if (source === 'jira') return <GitBranch className="h-3.5 w-3.5 text-blue-500 shrink-0" />;
  return <Brain className="h-3.5 w-3.5 text-indigo-500 shrink-0" />;
}

/**
 * Splits assistant markdown text so inline [1][2] markers render as clickable citation buttons
 * that focus the matching item inside the right-hand Evidence Drawer.
 */
function CitedMarkdown({
  content,
  onSelectCitation,
}: {
  content: string;
  onSelectCitation: (idx: number) => void;
}) {
  // Replace inline [N] with a custom markdown link protocol `citation:N` handled safely by custom `a` renderer
  const transformed = content.replace(/\[(\d+)\]/g, '[[$1]](citation:$1)');
  return (
    <div className="prose prose-sm max-w-none text-slate-800 dark:prose-invert dark:text-slate-200 prose-headings:font-display prose-p:leading-relaxed">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => (url.startsWith('citation:') || isSafeHttpUrl(url) ? url : '')}
        components={{
          a: ({ href, children }) => {
            if (href?.startsWith('citation:')) {
              const num = Number(href.replace('citation:', ''));
              return (
                <button
                  type="button"
                  onClick={() => onSelectCitation(num)}
                  className="mx-0.5 inline-flex items-center rounded bg-blue-600/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-blue-700 hover:bg-blue-600/25 dark:bg-blue-500/20 dark:text-blue-300 dark:hover:bg-blue-500/35 cursor-pointer align-baseline"
                  aria-label={`Inspect citation ${num}`}
                >
                  [{num}]
                </button>
              );
            }
            if (isSafeHttpUrl(href)) {
              return (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-600 underline dark:text-blue-400"
                >
                  {children}
                </a>
              );
            }
            return <span>{children}</span>;
          },
        }}
      >
        {transformed}
      </ReactMarkdown>
    </div>
  );
}

export function ChatWorkspacePage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const { resetLiveNodes, updateLiveNode } = useAppStore();

  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamedDraft, setStreamedDraft] = useState('');
  const [localMessages, setLocalMessages] = useState<ChatMessageItem[]>([]);
  const [timeline, setTimeline] = useState<TimelineStep[]>([]);
  const [expandedStepKey, setExpandedStepKey] = useState<string | null>(null);
  const [liveTools, setLiveTools] = useState<ToolCallLive[]>([]);
  const [activePlan, setActivePlan] = useState<AgentPlan | null>(null);
  const [activeEvidence, setActiveEvidence] = useState<EvidenceItem[]>([]);
  const [activeContradictions, setActiveContradictions] = useState<string[]>([]);
  const [activeGaps, setActiveGaps] = useState<string[]>([]);
  const [activeMemories, setActiveMemories] = useState<MemoryUsedItem[]>([]);
  const [activeVerification, setActiveVerification] = useState<CitationVerifierOutput | null>(null);
  const [lastRunStats, setLastRunStats] = useState<{
    runId: string;
    totalLatencyMs: number;
    totalTokens: number;
    totalCostUsd: number;
    citationAccuracy: number;
    toolCallCount: number;
    langsmithUrl?: string;
  } | null>(null);
  const [rightTab, setRightTab] = useState<'evidence' | 'plan' | 'memory'>('evidence');
  const [highlightedCitation, setHighlightedCitation] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [thinkingCollapsed, setThinkingCollapsed] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Prefill from ?q=... (e.g. from Onboarding suggestion)
  useEffect(() => {
    const q = searchParams.get('q');
    if (q) {
      setInput(q);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  const { data: sessionsData, isLoading: sessionsLoading } = useQuery({
    queryKey: ['sessions'],
    queryFn: () => apiRequest<{ sessions: SessionSummary[] }>('/api/sessions'),
  });

  const sessions = sessionsData?.sessions ?? [];

  useEffect(() => {
    if (!selectedSessionId && sessions.length > 0) {
      setSelectedSessionId(sessions[0].id);
    }
  }, [sessions, selectedSessionId]);

  const { data: sessionDetail } = useQuery({
    queryKey: ['session', selectedSessionId],
    queryFn: () =>
      apiRequest<{ session: SessionSummary; messages: ChatMessageItem[] }>(
        `/api/sessions/${selectedSessionId}`,
      ),
    enabled: Boolean(selectedSessionId),
  });

  useEffect(() => {
    if (sessionDetail?.messages && !isStreaming) {
      setLocalMessages(sessionDetail.messages);
      const lastAssistant = [...sessionDetail.messages]
        .reverse()
        .find((m) => m.role === 'assistant' && m.citations && m.citations.length > 0);
      if (lastAssistant?.citations && !isStreaming) {
        setActiveEvidence(
          lastAssistant.citations.map((c) => ({
            citationIndex: c.citationIndex,
            id: c.evidenceId,
            source: c.source as EvidenceItem['source'],
            externalId: c.evidenceId,
            title: c.title,
            snippet: c.snippet,
            url: c.url,
            timestamp: c.timestamp,
            relevanceScore: c.relevanceScore,
            freshnessScore: 1,
            injectionFlagged: false,
          })),
        );
      }
    }
  }, [sessionDetail, isStreaming]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [localMessages.length, streamedDraft, timeline.length]);

  const handleNewSession = async () => {
    try {
      const res = await apiRequest<{ session: SessionSummary }>('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ title: 'New Investigation' }),
      });
      await queryClient.invalidateQueries({ queryKey: ['sessions'] });
      setSelectedSessionId(res.session.id);
      setLocalMessages([]);
      setTimeline([]);
      setLiveTools([]);
      setActivePlan(null);
      setActiveEvidence([]);
      setActiveMemories([]);
      setActiveVerification(null);
      setLastRunStats(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create session');
    }
  };

  const handleDeleteSession = async (id: string) => {
    try {
      await apiRequest(`/api/sessions/${id}`, { method: 'DELETE' });
      await queryClient.invalidateQueries({ queryKey: ['sessions'] });
      if (selectedSessionId === id) {
        setSelectedSessionId(null);
        setLocalMessages([]);
      }
      toast.success('Session deleted');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const runQuery = async (questionText: string) => {
    const trimmed = questionText.trim();
    if (!trimmed || isStreaming) return;

    let targetSessionId = selectedSessionId;
    if (!targetSessionId) {
      const created = await apiRequest<{ session: SessionSummary }>('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ title: trimmed.slice(0, 60) }),
      });
      targetSessionId = created.session.id;
      setSelectedSessionId(targetSessionId);
      void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    }

    setInput('');
    setIsStreaming(true);
    setStreamedDraft('');
    setTimeline([]);
    setLiveTools([]);
    setActivePlan(null);
    setActiveEvidence([]);
    setActiveContradictions([]);
    setActiveGaps([]);
    setActiveMemories([]);
    setActiveVerification(null);
    setLastRunStats(null);
    setThinkingCollapsed(false);
    resetLiveNodes(null);

    const optimisticUser: ChatMessageItem = {
      id: `local_${Date.now()}`,
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString(),
    };
    setLocalMessages((prev) => [...prev, optimisticUser]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamChatSSE({
        sessionId: targetSessionId,
        question: trimmed,
        signal: controller.signal,
        onEvent: (evt: SSEEvent) => {
          if (evt.type === 'run_started') {
            resetLiveNodes(evt.runId);
          } else if (evt.type === 'node_start') {
            updateLiveNode(evt.node, { status: 'running' });
            const key = `${evt.node}-${evt.iteration}`;
            setTimeline((prev) => [
              ...prev.filter((s) => s.key !== key),
              { key, node: evt.node, iteration: evt.iteration, status: 'running' },
            ]);
          } else if (evt.type === 'node_end') {
            updateLiveNode(evt.node, {
              status: 'completed',
              durationMs: evt.durationMs,
              tokens: evt.tokens,
              summary: evt.summary,
            });
            const key = `${evt.node}-${evt.iteration}`;
            setTimeline((prev) =>
              prev.map((s) =>
                s.key === key
                  ? {
                      ...s,
                      status: 'completed',
                      durationMs: evt.durationMs,
                      tokens: evt.tokens,
                      costUsd: evt.costUsd,
                      summary: evt.summary,
                      data: evt.data,
                    }
                  : s,
              ),
            );
          } else if (evt.type === 'plan') {
            setActivePlan(evt.plan);
          } else if (evt.type === 'tool_call') {
            setLiveTools((prev) => {
              const exists = prev.some((t) => t.toolCallId === evt.toolCallId);
              if (exists) {
                return prev.map((t) =>
                  t.toolCallId === evt.toolCallId ? { ...t, ...evt } : t,
                );
              }
              return [...prev, evt];
            });
          } else if (evt.type === 'evidence') {
            setActiveEvidence(evt.items);
            setActiveContradictions(evt.contradictions);
            setActiveGaps(evt.gaps);
          } else if (evt.type === 'memory_used') {
            setActiveMemories(evt.memories);
          } else if (evt.type === 'token') {
            setStreamedDraft((prev) => prev + evt.text);
          } else if (evt.type === 'verification') {
            setActiveVerification(evt.result);
          } else if (evt.type === 'run_completed') {
            setLastRunStats({
              runId: evt.runId,
              totalLatencyMs: evt.totalLatencyMs,
              totalTokens: evt.totalTokens,
              totalCostUsd: evt.totalCostUsd,
              citationAccuracy: evt.citationAccuracy,
              toolCallCount: evt.toolCallCount,
              langsmithUrl: evt.langsmithUrl,
            });
            setStreamedDraft('');
            setLocalMessages((prev) => [
              ...prev,
              {
                id: evt.messageId,
                role: 'assistant',
                content: evt.answer,
                runId: evt.runId,
                feedback: 'none',
                createdAt: new Date().toISOString(),
              },
            ]);
            void queryClient.invalidateQueries({ queryKey: ['sessions'] });
            void queryClient.invalidateQueries({ queryKey: ['session', targetSessionId] });
            void queryClient.invalidateQueries({ queryKey: ['runs'] });
            void queryClient.invalidateQueries({ queryKey: ['memories'] });
          } else if (evt.type === 'error') {
            toast.error(evt.message);
          }
        },
      });
    } catch (err) {
      if (controller.signal.aborted) {
        toast.info('Generation stopped');
      } else {
        toast.error(err instanceof Error ? err.message : 'Failed to run agent');
      }
    } finally {
      setIsStreaming(false);
      abortRef.current = null;
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const handleFeedback = async (messageId: string, feedback: 'up' | 'down') => {
    try {
      await apiRequest(`/api/messages/${messageId}/feedback`, {
        method: 'PATCH',
        body: JSON.stringify({ feedback }),
      });
      setLocalMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, feedback } : m)),
      );
      toast.success('Feedback recorded');
    } catch {
      toast.error('Could not record feedback');
    }
  };

  const handleExportMarkdown = () => {
    const md = localMessages
      .map((m) => `### ${m.role === 'user' ? 'Question' : 'NEXUS-MCP Answer'}\n\n${m.content}\n`)
      .join('\n---\n\n');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nexus-mcp-session-${selectedSessionId ?? 'export'}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSelectCitation = (idx: number) => {
    setRightTab('evidence');
    setHighlightedCitation(idx);
  };

  const lastUserQuestion = useMemo(() => {
    const reversed = [...localMessages].reverse();
    return reversed.find((m) => m.role === 'user')?.content;
  }, [localMessages]);

  return (
    <div className="flex h-[calc(100vh-3.5rem)] flex-col lg:flex-row">
      {/* Left: Sessions List */}
      <aside className="flex w-full shrink-0 flex-col border-b border-slate-200 bg-white lg:w-64 lg:border-b-0 lg:border-r dark:border-slate-800 dark:bg-[#0C121F]">
        <div className="flex items-center justify-between border-b border-slate-200 p-3 dark:border-slate-800">
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
            Sessions
          </span>
          <Button size="sm" variant="secondary" onClick={handleNewSession}>
            <Plus className="h-3.5 w-3.5" />
            <span>New</span>
          </Button>
        </div>

        <div className="flex gap-1.5 overflow-x-auto p-2 lg:flex-1 lg:flex-col lg:overflow-y-auto">
          {sessionsLoading ? (
            <div className="space-y-2 p-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : sessions.length === 0 ? (
            <p className="p-3 text-xs text-slate-500 dark:text-slate-400">
              No investigations yet. Ask a question to begin.
            </p>
          ) : (
            sessions.map((s) => (
              <div
                key={s.id}
                className={cn(
                  'group flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs transition-colors shrink-0 lg:shrink',
                  selectedSessionId === s.id
                    ? 'bg-blue-600/10 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70',
                )}
              >
                <button
                  type="button"
                  onClick={() => setSelectedSessionId(s.id)}
                  className="min-w-0 flex-1 truncate text-left font-medium cursor-pointer"
                >
                  {s.title}
                </button>
                <button
                  type="button"
                  onClick={() => handleDeleteSession(s.id)}
                  aria-label={`Delete session ${s.title}`}
                  className="opacity-0 group-hover:opacity-100 text-slate-400 hover:text-red-500 transition-opacity cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </aside>

      {/* Center: Conversation + Live Thinking Timeline */}
      <section className="flex min-w-0 flex-1 flex-col bg-slate-50 dark:bg-[#090D16]">
        {/* Toolbar */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-white/80 px-4 py-2.5 dark:border-slate-800 dark:bg-[#0C121F]/80">
          <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
            {lastRunStats ? (
              <span className="font-mono tabular-nums">
                {formatMs(lastRunStats.totalLatencyMs)} · {lastRunStats.totalTokens.toLocaleString()} tok ·{' '}
                {formatUsd(lastRunStats.totalCostUsd)} · {(lastRunStats.citationAccuracy * 100).toFixed(0)}% cited
              </span>
            ) : (
              <span>Live Multi-Hop Agent · Read-only MCP tools</span>
            )}
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleExportMarkdown}
              disabled={localMessages.length === 0}
              aria-label="Export conversation as Markdown"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Markdown</span>
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => window.print()}
              disabled={localMessages.length === 0}
              aria-label="Print or save PDF"
            >
              <Printer className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">PDF</span>
            </Button>
          </div>
        </div>

        {/* Messages Scroll Viewport */}
        <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
          <div className="mx-auto max-w-3xl space-y-6">
            {localMessages.length === 0 && !isStreaming && (
              <EmptyState
                icon={<GitBranch className="h-8 w-8" />}
                title="Ask a cross-source or memory question"
                description="Query live Gmail threads, Notion docs, Jira tickets, or recall decisions from previous sessions with verified inline citations."
                action={
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        setInput('Summarize what changed in Project X this quarter and identify major risks.')
                      }
                    >
                      Project X quarterly risks
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        setInput('Which Jira tickets are blocked, and what do the related emails say about it?')
                      }
                    >
                      Blocked Jira + emails
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        setInput('Remember that we decided to launch the Pro tier at $49/mo on Friday.')
                      }
                    >
                      Save decision to memory
                    </Button>
                  </div>
                }
              />
            )}

            {localMessages.map((msg) => (
              <div
                key={msg.id}
                className={cn(
                  'rounded-xl border p-4 sm:p-5',
                  msg.role === 'user'
                    ? 'border-blue-200 bg-blue-50/70 dark:border-blue-900/50 dark:bg-blue-950/30'
                    : 'border-slate-200 bg-white dark:border-slate-800 dark:bg-[#111827]',
                )}
              >
                <div className="mb-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {msg.role === 'user' ? 'You' : 'NEXUS-MCP'}
                  </span>
                  <span className="font-mono">{formatDateTime(msg.createdAt)}</span>
                </div>

                {msg.role === 'user' ? (
                  <p className="text-sm leading-relaxed text-slate-900 dark:text-slate-100">
                    {msg.content}
                  </p>
                ) : (
                  <>
                    <CitedMarkdown
                      content={msg.content}
                      onSelectCitation={handleSelectCitation}
                    />
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            void navigator.clipboard.writeText(msg.content);
                            setCopiedId(msg.id);
                            setTimeout(() => setCopiedId(null), 1500);
                          }}
                          aria-label="Copy answer"
                        >
                          {copiedId === msg.id ? (
                            <Check className="h-3.5 w-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="h-3.5 w-3.5" />
                          )}
                          <span>Copy</span>
                        </Button>
                        {lastUserQuestion && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={isStreaming}
                            onClick={() => runQuery(lastUserQuestion)}
                            aria-label="Regenerate answer"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            <span>Regenerate</span>
                          </Button>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleFeedback(msg.id, 'up')}
                          aria-label="Mark answer helpful"
                          className={msg.feedback === 'up' ? 'text-emerald-500' : ''}
                        >
                          <ThumbsUp className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => handleFeedback(msg.id, 'down')}
                          aria-label="Mark answer unhelpful"
                          className={msg.feedback === 'down' ? 'text-red-500' : ''}
                        >
                          <ThumbsDown className="h-3.5 w-3.5" />
                        </Button>
                        {msg.runId && (
                          <Link
                            to={`/traces?runId=${msg.runId}`}
                            className="ml-2 font-mono text-xs text-blue-600 hover:underline dark:text-blue-400"
                          >
                            Inspect Trace
                          </Link>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </div>
            ))}

            {/* Live Collapsible Thinking Timeline */}
            {timeline.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0F1626]">
                <button
                  type="button"
                  onClick={() => setThinkingCollapsed((v) => !v)}
                  className="flex w-full items-center justify-between text-left cursor-pointer"
                  aria-expanded={!thinkingCollapsed}
                >
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {thinkingCollapsed ? (
                      <ChevronRight className="h-4 w-4" />
                    ) : (
                      <ChevronDown className="h-4 w-4" />
                    )}
                    <span>
                      Agent Thinking Timeline ({timeline.filter((t) => t.status === 'completed').length}/
                      {timeline.length} steps)
                    </span>
                  </div>
                  <span className="font-mono text-xs text-slate-500">
                    {isStreaming ? 'Running...' : 'Completed'}
                  </span>
                </button>

                {!thinkingCollapsed && (
                  <div className="mt-3 space-y-2 border-t border-slate-100 pt-3 dark:border-slate-800">
                    {timeline.map((step) => (
                      <div key={step.key} className="text-xs">
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedStepKey((prev) => (prev === step.key ? null : step.key))
                          }
                          className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={cn(
                                'h-2 w-2 rounded-full shrink-0',
                                step.status === 'running' ? 'bg-blue-500 animate-pulse' : 'bg-emerald-500',
                              )}
                            />
                            <span className="font-medium text-slate-800 dark:text-slate-200 whitespace-nowrap">
                              {NODE_LABELS[step.node]}
                              {step.iteration > 1 ? ` (Hop ${step.iteration})` : ''}
                            </span>
                            {step.summary && (
                              <span className="truncate text-slate-500 dark:text-slate-400">
                                — {step.summary}
                              </span>
                            )}
                          </div>
                          <span className="font-mono tabular-nums text-slate-500 shrink-0">
                            {step.durationMs !== undefined ? formatMs(step.durationMs) : '...'}
                          </span>
                        </button>
                        {expandedStepKey === step.key && step.data !== undefined && (
                          <pre className="mt-1 overflow-x-auto rounded-lg bg-slate-100 p-2.5 font-mono text-[11px] text-slate-700 dark:bg-slate-950 dark:text-slate-300">
                            {JSON.stringify(step.data, null, 2)}
                          </pre>
                        )}
                      </div>
                    ))}

                    {liveTools.length > 0 && (
                      <div className="mt-2 border-t border-slate-100 pt-2 dark:border-slate-800">
                        <p className="mb-1.5 px-2 text-[11px] font-semibold text-slate-500">
                          MCP Tool Invocations
                        </p>
                        <div className="space-y-1">
                          {liveTools.map((tc) => (
                            <div
                              key={tc.toolCallId}
                              className="flex items-center justify-between gap-2 rounded-md bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] dark:bg-slate-900/80"
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <Wrench className="h-3 w-3 text-blue-500 shrink-0" />
                                <span className="truncate text-slate-800 dark:text-slate-200">
                                  {tc.source}.{tc.toolName}({JSON.stringify(tc.args)})
                                </span>
                              </div>
                              <span className="shrink-0 tabular-nums text-slate-500">
                                {tc.status === 'error'
                                  ? `Err: ${tc.error?.slice(0, 32)}`
                                  : tc.durationMs !== undefined
                                    ? `${formatMs(tc.durationMs)} · ${tc.resultCount ?? 0} hits`
                                    : 'Running'}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Streaming Draft Output */}
            {isStreaming && streamedDraft && (
              <div className="rounded-xl border border-blue-200 bg-white p-5 dark:border-blue-900/60 dark:bg-[#111827]">
                <div className="mb-2 text-xs font-semibold text-blue-600 dark:text-blue-400">
                  NEXUS-MCP · Streaming verified synthesis...
                </div>
                <CitedMarkdown
                  content={streamedDraft}
                  onSelectCitation={handleSelectCitation}
                />
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </div>

        {/* Input Composer */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runQuery(input);
          }}
          className="border-t border-slate-200 bg-white p-3 sm:p-4 dark:border-slate-800 dark:bg-[#0C121F]"
        >
          <div className="mx-auto flex max-w-3xl items-end gap-2">
            <label htmlFor="chat-question" className="sr-only">
              Ask NEXUS-MCP
            </label>
            <textarea
              id="chat-question"
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void runQuery(input);
                }
              }}
              placeholder="Ask across Gmail, Notion, Jira, and your long-term memory..."
              className="flex-1 resize-none rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            />
            {isStreaming ? (
              <Button variant="destructive" onClick={handleStop} aria-label="Stop generation">
                <Square className="h-4 w-4" />
                <span>Stop</span>
              </Button>
            ) : (
              <Button type="submit" disabled={!input.trim()} aria-label="Send question">
                <Send className="h-4 w-4" />
                <span>Ask</span>
              </Button>
            )}
          </div>
        </form>
      </section>

      {/* Right Inspector Drawer: Evidence | Plan | Memory used */}
      <aside className="flex w-full shrink-0 flex-col border-t border-slate-200 bg-white lg:w-96 lg:border-t-0 lg:border-l dark:border-slate-800 dark:bg-[#0C121F]">
        <div className="flex items-center gap-2 border-b border-slate-200 p-2 dark:border-slate-800">
          <div
            role="tablist"
            aria-label="Run inspector tabs"
            className="grid flex-1 grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900"
          >
            {(
              [
                { id: 'evidence', label: `Evidence (${activeEvidence.length})` },
                { id: 'plan', label: `Plan (${activePlan?.subQuestions.length ?? 0})` },
                { id: 'memory', label: `Memory (${activeMemories.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                role="tab"
                type="button"
                aria-selected={rightTab === tab.id}
                onClick={() => {
                  setRightTab(tab.id);
                  setMobileInspectorOpen(true);
                }}
                className={cn(
                  'rounded-md px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer',
                  rightTab === tab.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200',
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setMobileInspectorOpen((v) => !v)}
            aria-expanded={mobileInspectorOpen}
            aria-label={mobileInspectorOpen ? 'Collapse inspector drawer' : 'Expand inspector drawer'}
            className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 lg:hidden dark:text-slate-400 dark:hover:bg-slate-800 cursor-pointer"
          >
            {mobileInspectorOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          </button>
        </div>

        <div className={cn('flex-1 overflow-y-auto p-4', mobileInspectorOpen ? 'block max-h-64 lg:max-h-none' : 'hidden lg:block')}>
          {rightTab === 'evidence' && (
            <div className="space-y-3">
              {activeVerification && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/70">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      Citation Verifier
                    </span>
                    <span className="font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                      {(activeVerification.citationAccuracy * 100).toFixed(0)}% verified
                    </span>
                  </div>
                  {activeVerification.unsupportedClaims.length > 0 && (
                    <p className="mt-1 text-amber-600 dark:text-amber-400">
                      Flagged/removed: {activeVerification.unsupportedClaims.join('; ')}
                    </p>
                  )}
                </div>
              )}

              {activeContradictions.length > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span>Contradictions Detected</span>
                  </div>
                  <ul className="mt-1 list-disc pl-4 space-y-0.5">
                    {activeContradictions.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                </div>
              )}

              {activeEvidence.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Evidence snippets retrieved during your investigation appear here with source
                  links, timestamps, and relevance scores.
                </p>
              ) : (
                activeEvidence.map((item) => (
                  <div
                    key={item.id}
                    className={cn(
                      'rounded-lg border p-3.5 transition-colors',
                      highlightedCitation === item.citationIndex
                        ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-950/30'
                        : 'border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-900/50',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-xs font-bold text-blue-600 dark:text-blue-400">
                          [{item.citationIndex}]
                        </span>
                        <SourceIcon source={item.source} />
                        <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {item.title}
                        </span>
                      </div>
                      {isSafeHttpUrl(item.url) && (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-blue-600 hover:underline dark:text-blue-400 shrink-0"
                          aria-label={`Open original ${item.source} item`}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>

                    <p className="mt-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                      {item.snippet}
                    </p>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="capitalize">
                        {item.source} · {formatDateTime(item.timestamp)}
                      </span>
                      <span className="font-mono tabular-nums">
                        Relevance {(item.relevanceScore * 100).toFixed(0)}%
                      </span>
                    </div>

                    {item.injectionFlagged && (
                      <div className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                        <ShieldAlert className="h-3.5 w-3.5" />
                        <span>Prompt-injection pattern isolated as inert data</span>
                      </div>
                    )}
                  </div>
                ))
              )}

              {activeGaps.length > 0 && (
                <div className="rounded-lg border border-slate-200 p-3 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-400">
                  <p className="font-semibold text-slate-800 dark:text-slate-200">Identified Gaps</p>
                  <ul className="mt-1 list-disc pl-4 space-y-0.5">
                    {activeGaps.map((g) => (
                      <li key={g}>{g}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {rightTab === 'plan' && (
            <div className="space-y-3">
              {!activePlan ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  When a query requires multi-hop reasoning, the Zod-validated decomposition plan
                  appears here.
                </p>
              ) : (
                <>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/60">
                    <p className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {activePlan.goal}
                    </p>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                      {activePlan.strategy}
                    </p>
                  </div>
                  {activePlan.subQuestions.map((sq) => (
                    <div
                      key={sq.id}
                      className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-blue-600 dark:text-blue-400">
                          {sq.id} · {sq.targetSource}.{sq.toolName}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {sq.parallelizable ? 'Parallel' : 'Sequential'}
                        </span>
                      </div>
                      <p className="mt-1.5 font-medium text-slate-800 dark:text-slate-200">
                        {sq.question}
                      </p>
                      {sq.dependsOn.length > 0 && (
                        <p className="mt-1 font-mono text-[11px] text-slate-500">
                          Depends on: {sq.dependsOn.join(', ')}
                        </p>
                      )}
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          {rightTab === 'memory' && (
            <div className="space-y-3">
              {activeMemories.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  No long-term memories were retrieved for this run. Durable facts you state or
                  discover are automatically saved to Memory Center.
                </p>
              ) : (
                activeMemories.map((mem) => (
                  <div
                    key={mem.id}
                    className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
                  >
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span className="capitalize font-medium text-indigo-600 dark:text-indigo-400">
                        {mem.type} memory
                      </span>
                      <span className="font-mono tabular-nums">
                        Match {(mem.score * 100).toFixed(0)}% · Imp {(mem.importance * 100).toFixed(0)}%
                      </span>
                    </div>
                    <p className="mt-1.5 text-slate-800 dark:text-slate-200">{mem.content}</p>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
