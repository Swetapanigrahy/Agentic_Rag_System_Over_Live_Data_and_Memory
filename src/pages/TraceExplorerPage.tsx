import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Activity, ExternalLink, Wrench } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { cn, formatDateTime, formatMs, formatUsd, isSafeHttpUrl } from '../lib/utils';
import { EmptyState, Skeleton, Surface } from '../components/ui/primitives';

interface RunRow {
  id: string;
  question: string;
  route?: string;
  status: string;
  provider: string;
  modelSmart: string;
  totalLatencyMs: number;
  totalTokens: number;
  totalCostUsd: number;
  toolCallCount: number;
  citationAccuracy: number;
  langsmithUrl?: string;
  createdAt: string;
}

interface RunDetailResponse {
  run: RunRow & {
    rewrittenQuestion?: string;
    answer: string;
    promptVersions?: Record<string, string>;
    plan?: Record<string, unknown>;
    errorMessage?: string;
  };
  steps: Array<{
    id: string;
    node: string;
    iteration: number;
    durationMs: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    model?: string;
    promptVersion?: string;
    summary: string;
  }>;
  toolCalls: Array<{
    id: string;
    source: string;
    toolName: string;
    args: Record<string, unknown>;
    status: string;
    durationMs: number;
    resultCount: number;
    outputPreview?: Record<string, unknown>;
    errorMessage?: string;
  }>;
  evidence: Array<{
    id: string;
    citationIndex: number;
    source: string;
    title: string;
    snippet: string;
    relevanceScore: number;
  }>;
  memoriesUsed: Array<{ id: string; type: string; content: string }>;
  memoriesWritten: Array<{ id: string; type: string; content: string }>;
}

export function TraceExplorerPage() {
  const [params] = useSearchParams();
  const [selectedId, setSelectedId] = useState<string | null>(params.get('runId'));

  const { data: runsData, isLoading } = useQuery({
    queryKey: ['runs'],
    queryFn: () => apiRequest<{ runs: RunRow[] }>('/api/runs'),
  });

  const runs = runsData?.runs ?? [];

  useEffect(() => {
    if (!selectedId && runs.length > 0) {
      setSelectedId(runs[0].id);
    }
  }, [runs, selectedId]);

  const { data: detail, isLoading: detailLoading } = useQuery({
    queryKey: ['run-detail', selectedId],
    queryFn: () => apiRequest<RunDetailResponse>(`/api/runs/${selectedId}`),
    enabled: Boolean(selectedId),
  });

  const totalStepMs = Math.max(
    1,
    detail?.steps?.reduce((acc, s) => acc + s.durationMs, 0) ?? 1,
  );

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      <div>
        <h1 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
          Trace Explorer
        </h1>
        <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
          Every persisted agent run, waterfall step latency, token count, USD cost, MCP tool
          payload, and LangSmith deep link.
        </p>
      </div>

      {isLoading ? (
        <div className="mt-6 space-y-3">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : runs.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            icon={<Activity className="h-8 w-8" />}
            title="No agent runs recorded yet"
            description="Submit a question in Workspace to inspect real waterfall step timings, token costs, tool calls, and citation verification."
          />
        </div>
      ) : (
        <div className="mt-6 space-y-6">
          {/* Runs Table */}
          <Surface className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <th className="px-4 py-3 font-medium">Question</th>
                  <th className="px-3 py-3 font-medium">Status</th>
                  <th className="px-3 py-3 font-medium text-right">Latency</th>
                  <th className="px-3 py-3 font-medium text-right">Tokens</th>
                  <th className="px-3 py-3 font-medium text-right">Cost</th>
                  <th className="px-3 py-3 font-medium text-right">Tools</th>
                  <th className="px-3 py-3 font-medium text-right">Cited</th>
                  <th className="px-4 py-3 font-medium text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {runs.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => setSelectedId(r.id)}
                    className={cn(
                      'cursor-pointer transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/50',
                      selectedId === r.id && 'bg-blue-50/70 dark:bg-blue-950/30',
                    )}
                  >
                    <td className="max-w-xs truncate px-4 py-3 font-medium text-slate-900 dark:text-slate-100">
                      {r.question}
                    </td>
                    <td className="px-3 py-3 capitalize">
                      <span
                        className={cn(
                          'font-medium',
                          r.status === 'completed'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : r.status === 'error'
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-amber-600 dark:text-amber-400',
                        )}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {formatMs(r.totalLatencyMs)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {r.totalTokens.toLocaleString()}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {formatUsd(r.totalCostUsd)}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {r.toolCallCount}
                    </td>
                    <td className="px-3 py-3 text-right font-mono tabular-nums">
                      {(r.citationAccuracy * 100).toFixed(0)}%
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-500">
                      {formatDateTime(r.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Surface>

          {/* Selected Trace Waterfall Detail */}
          {detailLoading ? (
            <Skeleton className="h-64 w-full" />
          ) : detail ? (
            <div className="grid gap-6 lg:grid-cols-12">
              <Surface className="p-5 lg:col-span-7">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
                      Execution Waterfall
                    </h2>
                    <p className="mt-1 text-xs text-slate-500">
                      Provider: <span className="font-mono">{detail.run.provider}</span> · Route:{' '}
                      <span className="font-mono">{detail.run.route ?? '—'}</span>
                    </p>
                  </div>
                  {isSafeHttpUrl(detail.run.langsmithUrl) && (
                    <a
                      href={detail.run.langsmithUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      <span>Open in LangSmith</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                </div>

                {detail.run.rewrittenQuestion && (
                  <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-900/60">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Rewritten Query:{' '}
                    </span>
                    <span className="text-slate-600 dark:text-slate-400">
                      {detail.run.rewrittenQuestion}
                    </span>
                  </div>
                )}

                <div className="mt-4 space-y-3">
                  {detail.steps.map((step) => {
                    const widthPct = Math.max(4, Math.round((step.durationMs / totalStepMs) * 100));
                    return (
                      <div key={step.id} className="text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                            {step.node}
                            {step.iteration > 1 ? ` #${step.iteration}` : ''}
                            {step.promptVersion ? ` (${step.promptVersion})` : ''}
                          </span>
                          <span className="font-mono tabular-nums text-slate-500">
                            {formatMs(step.durationMs)} · {step.inputTokens + step.outputTokens} tok ·{' '}
                            {formatUsd(step.costUsd)}
                          </span>
                        </div>
                        <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                          <div
                            className="h-full rounded-full bg-blue-600 dark:bg-blue-500"
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                        <p className="mt-1 text-slate-600 dark:text-slate-400">{step.summary}</p>
                      </div>
                    );
                  })}
                </div>
              </Surface>

              <div className="space-y-6 lg:col-span-5">
                <Surface className="p-5">
                  <h3 className="font-display text-sm font-semibold text-slate-950 dark:text-white">
                    Tool-Call Inspector ({detail.toolCalls.length})
                  </h3>
                  {detail.toolCalls.length === 0 ? (
                    <p className="mt-2 text-xs text-slate-500">No MCP tool calls in this run.</p>
                  ) : (
                    <div className="mt-3 space-y-3">
                      {detail.toolCalls.map((tc) => (
                        <div
                          key={tc.id}
                          className="rounded-lg border border-slate-200 p-3 text-xs dark:border-slate-800"
                        >
                          <div className="flex items-center justify-between">
                            <span className="inline-flex items-center gap-1.5 font-mono font-semibold">
                              <Wrench className="h-3.5 w-3.5 text-blue-500" />
                              {tc.source}.{tc.toolName}
                            </span>
                            <span className="font-mono tabular-nums text-slate-500">
                              {formatMs(tc.durationMs)} · {tc.resultCount} hits
                            </span>
                          </div>
                          <pre className="mt-2 overflow-x-auto rounded bg-slate-100 p-2 font-mono text-[11px] dark:bg-slate-950">
                            {JSON.stringify(tc.args, null, 2)}
                          </pre>
                          {tc.errorMessage && (
                            <p className="mt-1.5 text-red-600 dark:text-red-400">{tc.errorMessage}</p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </Surface>

                <Surface className="p-5">
                  <h3 className="font-display text-sm font-semibold text-slate-950 dark:text-white">
                    Memory Read &amp; Written
                  </h3>
                  <div className="mt-3 space-y-2 text-xs">
                    <p className="font-medium text-slate-600 dark:text-slate-400">
                      Read ({detail.memoriesUsed.length})
                    </p>
                    {detail.memoriesUsed.map((m) => (
                      <p key={m.id} className="rounded bg-slate-50 p-2 dark:bg-slate-900">
                        [{m.type}] {m.content}
                      </p>
                    ))}
                    <p className="pt-2 font-medium text-slate-600 dark:text-slate-400">
                      Written ({detail.memoriesWritten.length})
                    </p>
                    {detail.memoriesWritten.map((m) => (
                      <p key={m.id} className="rounded bg-emerald-50/70 p-2 dark:bg-emerald-950/30">
                        [{m.type}] {m.content}
                      </p>
                    ))}
                  </div>
                </Surface>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
