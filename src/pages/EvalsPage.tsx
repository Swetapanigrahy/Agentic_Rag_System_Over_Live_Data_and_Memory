import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { CheckCircle2, Play, Plus, Sparkles, Trash2, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '../lib/api';
import { formatDateTime, formatMs, formatUsd } from '../lib/utils';
import { Button, EmptyState, Input, Modal, Skeleton, Surface, Textarea } from '../components/ui/primitives';

interface EvalCaseItem {
  id: string;
  question: string;
  expectedFacts: string[];
  expectedSources: Array<'gmail' | 'notion' | 'jira'>;
  tags: string[];
  generatedFromWorkspace: boolean;
}

interface EvalOutcome {
  caseId: string;
  question: string;
  passed: boolean;
  citationAccuracy: number;
  groundedness: number;
  toolCallCount: number;
  toolEfficiency: number;
  latencyMs: number;
  costUsd: number;
  judgeReasoning: string;
}

interface EvalResultItem {
  id: string;
  suiteName: string;
  totalCases: number;
  passedCases: number;
  avgCitationAccuracy: number;
  avgGroundedness: number;
  avgToolEfficiency: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  avgCostUsd: number;
  outcomes: EvalOutcome[];
  createdAt: string;
}

export function EvalsPage() {
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [expectedFactsRaw, setExpectedFactsRaw] = useState('');
  const [selectedSources, setSelectedSources] = useState<Array<'gmail' | 'notion' | 'jira'>>([]);
  const [running, setRunning] = useState(false);
  const [generating, setGenerating] = useState(false);

  const { data: casesData, isLoading: casesLoading } = useQuery({
    queryKey: ['eval-cases'],
    queryFn: () => apiRequest<{ cases: EvalCaseItem[] }>('/api/evals/cases'),
  });

  const { data: resultsData, isLoading: resultsLoading } = useQuery({
    queryKey: ['eval-results'],
    queryFn: () => apiRequest<{ results: EvalResultItem[] }>('/api/evals/results'),
  });

  const cases = casesData?.cases ?? [];
  const results = resultsData?.results ?? [];
  const latestResult = results[0];

  const trendData = [...results]
    .reverse()
    .map((r, i) => ({
      run: `#${i + 1}`,
      citationAccuracy: Number((r.avgCitationAccuracy * 100).toFixed(1)),
      groundedness: Number((r.avgGroundedness * 100).toFixed(1)),
      p50Ms: r.latencyP50Ms,
      p95Ms: r.latencyP95Ms,
      costCents: Number((r.avgCostUsd * 100).toFixed(3)),
    }));

  const handleCreateCase = async (e: React.FormEvent) => {
    e.preventDefault();
    const expectedFacts = expectedFactsRaw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (!question.trim() || expectedFacts.length === 0) {
      toast.error('Provide a question and at least one expected fact.');
      return;
    }
    try {
      await apiRequest('/api/evals/cases', {
        method: 'POST',
        body: JSON.stringify({
          question,
          expectedFacts,
          expectedSources: selectedSources,
          tags: ['manual'],
        }),
      });
      await queryClient.invalidateQueries({ queryKey: ['eval-cases'] });
      setModalOpen(false);
      setQuestion('');
      setExpectedFactsRaw('');
      setSelectedSources([]);
      toast.success('Golden eval case added');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to create case');
    }
  };

  const handleDeleteCase = async (id: string) => {
    try {
      await apiRequest(`/api/evals/cases/${id}`, { method: 'DELETE' });
      await queryClient.invalidateQueries({ queryKey: ['eval-cases'] });
      toast.success('Eval case deleted');
    } catch {
      toast.error('Delete failed');
    }
  };

  const handleGenerateFromWorkspace = async () => {
    setGenerating(true);
    try {
      const res = await apiRequest<{ count: number }>('/api/evals/generate-from-workspace', {
        method: 'POST',
      });
      await queryClient.invalidateQueries({ queryKey: ['eval-cases'] });
      toast.success(`Generated ${res.count} golden cases from your live workspace`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Generation failed');
    } finally {
      setGenerating(false);
    }
  };

  const handleRunSuite = async () => {
    setRunning(true);
    try {
      const res = await apiRequest<{ result: EvalResultItem }>('/api/evals/run', {
        method: 'POST',
        body: JSON.stringify({ suiteName: 'Workspace Golden Set' }),
      });
      await queryClient.invalidateQueries({ queryKey: ['eval-results'] });
      toast.success(
        `Eval complete: ${res.result.passedCases}/${res.result.totalCases} passed (${(
          res.result.avgCitationAccuracy * 100
        ).toFixed(1)}% citation accuracy)`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Eval run failed');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
            Evaluation Harness
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Measure citation accuracy, LLM-as-judge groundedness, tool efficiency, latency p50/p95,
            and cost per query against a golden set built from your own workspace.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={generating}
            onClick={handleGenerateFromWorkspace}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{generating ? 'Generating...' : 'Generate from Workspace'}</span>
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setModalOpen(true)}>
            <Plus className="h-3.5 w-3.5" />
            <span>Add Case</span>
          </Button>
          <Button size="sm" disabled={running || cases.length === 0} onClick={handleRunSuite}>
            <Play className="h-3.5 w-3.5" />
            <span>{running ? 'Running Suite...' : 'Run Golden Set'}</span>
          </Button>
        </div>
      </div>

      {/* Summary KPI Row (Only when real eval results exist) */}
      {latestResult && (
        <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-5">
          <Surface className="p-4">
            <p className="text-xs text-slate-500">Citation Accuracy</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
              {(latestResult.avgCitationAccuracy * 100).toFixed(1)}%
            </p>
          </Surface>
          <Surface className="p-4">
            <p className="text-xs text-slate-500">Groundedness</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-blue-600 dark:text-blue-400">
              {(latestResult.avgGroundedness * 100).toFixed(1)}%
            </p>
          </Surface>
          <Surface className="p-4">
            <p className="text-xs text-slate-500">Latency p50 / p95</p>
            <p className="mt-1 font-mono text-xl font-semibold tabular-nums">
              {formatMs(latestResult.latencyP50Ms)} / {formatMs(latestResult.latencyP95Ms)}
            </p>
          </Surface>
          <Surface className="p-4">
            <p className="text-xs text-slate-500">Avg Cost / Query</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums">
              {formatUsd(latestResult.avgCostUsd)}
            </p>
          </Surface>
          <Surface className="p-4">
            <p className="text-xs text-slate-500">Pass Rate</p>
            <p className="mt-1 font-mono text-2xl font-semibold tabular-nums">
              {latestResult.passedCases}/{latestResult.totalCases}
            </p>
          </Surface>
        </div>
      )}

      {/* Recharts Quality & Latency Trends */}
      {trendData.length > 0 && (
        <div className="mt-6 grid gap-6 lg:grid-cols-2">
          <Surface className="p-5">
            <h2 className="font-display text-sm font-semibold text-slate-950 dark:text-white">
              Citation Accuracy &amp; Groundedness (%)
            </h2>
            <div className="mt-4 h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trendData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" strokeOpacity={0.25} />
                  <XAxis dataKey="run" tick={{ fontSize: 11 }} />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Line type="monotone" dataKey="citationAccuracy" name="Citation %" stroke="#10b981" strokeWidth={2} />
                  <Line type="monotone" dataKey="groundedness" name="Groundedness %" stroke="#3b82f6" strokeWidth={2} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Surface>

          <Surface className="p-5">
            <h2 className="font-display text-sm font-semibold text-slate-950 dark:text-white">
              Latency p50 vs p95 (ms)
            </h2>
            <div className="mt-4 h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={trendData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" strokeOpacity={0.25} />
                  <XAxis dataKey="run" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="p50Ms" name="p50 (ms)" fill="#3b82f6" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="p95Ms" name="p95 (ms)" fill="#6366f1" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </Surface>
        </div>
      )}

      {/* Latest Run Per-Question Pass/Fail Table */}
      {latestResult && (
        <Surface className="mt-6 overflow-x-auto">
          <div className="border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
            <h2 className="font-display text-sm font-semibold text-slate-950 dark:text-white">
              Latest Run Breakdown — {formatDateTime(latestResult.createdAt)}
            </h2>
          </div>
          <table className="w-full min-w-[720px] text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-slate-800">
                <th className="px-4 py-3 font-medium">Question</th>
                <th className="px-3 py-3 font-medium">Result</th>
                <th className="px-3 py-3 font-medium text-right">Citation</th>
                <th className="px-3 py-3 font-medium text-right">Grounded</th>
                <th className="px-3 py-3 font-medium text-right">Latency</th>
                <th className="px-3 py-3 font-medium text-right">Cost</th>
                <th className="px-4 py-3 font-medium">Judge Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {latestResult.outcomes.map((o) => (
                <tr key={o.caseId}>
                  <td className="max-w-xs px-4 py-3 font-medium text-slate-900 dark:text-slate-100">
                    {o.question}
                  </td>
                  <td className="px-3 py-3">
                    {o.passed ? (
                      <span className="inline-flex items-center gap-1 font-medium text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Pass
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 font-medium text-red-600 dark:text-red-400">
                        <XCircle className="h-3.5 w-3.5" /> Fail
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">
                    {(o.citationAccuracy * 100).toFixed(0)}%
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">
                    {(o.groundedness * 100).toFixed(0)}%
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">
                    {formatMs(o.latencyMs)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono tabular-nums">
                    {formatUsd(o.costUsd)}
                  </td>
                  <td className="max-w-sm px-4 py-3 text-slate-600 dark:text-slate-400">
                    {o.judgeReasoning}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Surface>
      )}

      {/* Golden Cases List */}
      <div className="mt-6">
        <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
          Golden Evaluation Cases ({cases.length})
        </h2>
        <div className="mt-3 space-y-3">
          {casesLoading || resultsLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : cases.length === 0 ? (
            <EmptyState
              icon={<CheckCircle2 className="h-8 w-8" />}
              title="No golden cases defined yet"
              description="Add evaluation cases manually or generate cases grounded in your real connected Gmail, Notion, Jira, and Memory data."
              action={<Button onClick={() => setModalOpen(true)}>Add First Eval Case</Button>}
            />
          ) : (
            cases.map((c) => (
              <Surface key={c.id} className="flex items-start justify-between gap-4 p-4">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {c.question}
                  </p>
                  <ul className="mt-1.5 list-disc pl-5 text-xs text-slate-600 dark:text-slate-400">
                    {c.expectedFacts.map((f, i) => (
                      <li key={i}>{f}</li>
                    ))}
                  </ul>
                  {c.expectedSources.length > 0 && (
                    <p className="mt-2 font-mono text-[11px] text-slate-500">
                      Expected sources: {c.expectedSources.join(', ')}
                    </p>
                  )}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => handleDeleteCase(c.id)}
                  aria-label={`Delete eval case ${c.question}`}
                >
                  <Trash2 className="h-4 w-4 hover:text-red-500" />
                </Button>
              </Surface>
            ))
          )}
        </div>
      </div>

      {/* Add Case Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="Add Golden Evaluation Case"
        description="Define a verifiable question and expected facts grounded in your real data or memories."
      >
        <form onSubmit={handleCreateCase} className="space-y-4">
          <div>
            <label htmlFor="eval-q" className="mb-1.5 block text-xs font-medium">
              Question
            </label>
            <Input
              id="eval-q"
              required
              placeholder="e.g. What did I decide about the Pro tier launch price?"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="eval-facts" className="mb-1.5 block text-xs font-medium">
              Expected Verifiable Facts (one per line)
            </label>
            <Textarea
              id="eval-facts"
              required
              rows={4}
              placeholder="Pro tier price is $49/mo&#10;Launch scheduled for Friday"
              value={expectedFactsRaw}
              onChange={(e) => setExpectedFactsRaw(e.target.value)}
            />
          </div>
          <div>
            <p className="mb-1.5 text-xs font-medium">Expected Live Sources (optional)</p>
            <div className="flex gap-3 text-xs">
              {(['gmail', 'notion', 'jira'] as const).map((src) => (
                <label key={src} className="inline-flex items-center gap-1.5 capitalize">
                  <input
                    type="checkbox"
                    checked={selectedSources.includes(src)}
                    onChange={(e) => {
                      setSelectedSources((prev) =>
                        e.target.checked ? [...prev, src] : prev.filter((x) => x !== src),
                      );
                    }}
                  />
                  <span>{src}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Save Case</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
