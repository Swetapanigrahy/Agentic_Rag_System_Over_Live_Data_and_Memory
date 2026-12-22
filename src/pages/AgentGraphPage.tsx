import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { AgentNodeName } from '../../shared/schemas';
import { apiRequest } from '../lib/api';
import { formatMs } from '../lib/utils';
import { useAppStore } from '../store/useAppStore';
import { Surface } from '../components/ui/primitives';

interface RunListItem {
  id: string;
  question: string;
  status: string;
  totalLatencyMs: number;
  createdAt: string;
}

interface RunDetail {
  run: { id: string; question: string; route?: string; replanCount: number };
  steps: Array<{
    node: AgentNodeName;
    iteration: number;
    durationMs: number;
    inputTokens: number;
    outputTokens: number;
    model?: string;
    promptVersion?: string;
    summary: string;
  }>;
}

const GRAPH_COORDS: Record<AgentNodeName, { x: number; y: number; title: string; role: string }> = {
  router: { x: 40, y: 120, title: '1. Router', role: 'Classify query' },
  memoryRetrieve: { x: 250, y: 40, title: '2. Memory Retrieve', role: 'Atlas Vector + Summary' },
  queryRewrite: { x: 470, y: 40, title: '3. Query Rewrite', role: 'Resolve dates & entities' },
  planner: { x: 690, y: 40, title: '4. Planner', role: 'Zod DAG sub-questions' },
  toolExecutor: { x: 690, y: 200, title: '5. Tool Executor', role: 'Parallel MCP Calls' },
  evidenceGrader: { x: 470, y: 200, title: '6. Evidence Grader', role: 'Relevance & Re-plan' },
  synthesizer: { x: 250, y: 240, title: '7. Synthesizer', role: 'SSE Cited Answer' },
  citationVerifier: { x: 470, y: 340, title: '8. Citation Verifier', role: 'Claim vs Snippet Audit' },
  memoryWrite: { x: 690, y: 340, title: '9. Memory Write', role: 'Dedupe, Merge & Decay' },
};

const BASE_EDGES: Edge[] = [
  { id: 'e-r-m', source: 'router', target: 'memoryRetrieve', animated: true },
  { id: 'e-r-s', source: 'router', target: 'synthesizer', label: 'chit-chat', style: { strokeDasharray: '4 4' } },
  { id: 'e-m-q', source: 'memoryRetrieve', target: 'queryRewrite', animated: true },
  { id: 'e-m-s', source: 'memoryRetrieve', target: 'synthesizer', label: 'memory-only', style: { strokeDasharray: '4 4' } },
  { id: 'e-q-p', source: 'queryRewrite', target: 'planner', animated: true },
  { id: 'e-p-t', source: 'planner', target: 'toolExecutor', animated: true },
  { id: 'e-t-g', source: 'toolExecutor', target: 'evidenceGrader', animated: true },
  {
    id: 'e-g-p',
    source: 'evidenceGrader',
    target: 'planner',
    label: 're-plan (max 3)',
    style: { stroke: '#6366f1', strokeDasharray: '5 5' },
  },
  { id: 'e-g-s', source: 'evidenceGrader', target: 'synthesizer', animated: true },
  { id: 'e-s-v', source: 'synthesizer', target: 'citationVerifier', animated: true },
  { id: 'e-v-w', source: 'citationVerifier', target: 'memoryWrite', animated: true },
].map((e) => ({
  ...e,
  markerEnd: { type: MarkerType.ArrowClosed, color: '#3b82f6' },
  style: { stroke: '#3b82f6', strokeWidth: 1.5, ...e.style },
}));

export function AgentGraphPage() {
  const { liveNodes, theme } = useAppStore();
  const [selectedRunId, setSelectedRunId] = useState<string>('');
  const [selectedNodeId, setSelectedNodeId] = useState<AgentNodeName>('router');

  const { data: runsData } = useQuery({
    queryKey: ['runs'],
    queryFn: () => apiRequest<{ runs: RunListItem[] }>('/api/runs'),
  });

  const effectiveRunId = selectedRunId || runsData?.runs?.[0]?.id || '';

  const { data: runDetail } = useQuery({
    queryKey: ['run-detail', effectiveRunId],
    queryFn: () => apiRequest<RunDetail>(`/api/runs/${effectiveRunId}`),
    enabled: Boolean(effectiveRunId),
  });

  const nodes: Node[] = useMemo(() => {
    const stepMap = new Map<string, RunDetail['steps'][number]>();
    for (const step of runDetail?.steps ?? []) {
      stepMap.set(step.node, step);
    }

    return (Object.keys(GRAPH_COORDS) as AgentNodeName[]).map((nodeId) => {
      const cfg = GRAPH_COORDS[nodeId];
      const live = liveNodes[nodeId];
      const persisted = stepMap.get(nodeId);
      const status =
        live?.status !== 'idle'
          ? live.status
          : persisted
            ? 'completed'
            : 'idle';

      const duration = live?.durationMs ?? persisted?.durationMs;
      const borderColor =
        status === 'running'
          ? '#3b82f6'
          : status === 'completed'
            ? '#10b981'
            : theme === 'dark'
              ? '#334155'
              : '#cbd5e1';

      return {
        id: nodeId,
        position: { x: cfg.x, y: cfg.y },
        data: {
          label: (
            <div className="text-left">
              <div className="flex items-center justify-between gap-2">
                <span className="font-display text-xs font-semibold">{cfg.title}</span>
                {duration !== undefined && (
                  <span className="font-mono text-[10px] opacity-75">{formatMs(duration)}</span>
                )}
              </div>
              <div className="mt-0.5 text-[10px] opacity-70">{cfg.role}</div>
            </div>
          ),
        },
        style: {
          width: 178,
          borderRadius: 10,
          padding: 10,
          border: `1.5px solid ${borderColor}`,
          background: theme === 'dark' ? '#111827' : '#ffffff',
          color: theme === 'dark' ? '#f1f5f9' : '#0f172a',
          boxShadow:
            status === 'running'
              ? '0 0 0 3px rgba(59,130,246,0.28)'
              : selectedNodeId === nodeId
                ? '0 0 0 2px rgba(99,102,241,0.4)'
                : 'none',
        },
      };
    });
  }, [liveNodes, runDetail, theme, selectedNodeId]);

  const selectedStep = runDetail?.steps?.find((s) => s.node === selectedNodeId);

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-950 dark:text-white">
            LangGraph Agent Topology
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Real-time 9-node execution graph with conditional re-plan loop and per-node telemetry.
          </p>
        </div>

        {(runsData?.runs?.length ?? 0) > 0 && (
          <div className="flex items-center gap-2">
            <label htmlFor="graph-run-select" className="text-xs text-slate-500">
              Inspect Run:
            </label>
            <select
              id="graph-run-select"
              value={effectiveRunId}
              onChange={(e) => setSelectedRunId(e.target.value)}
              className="h-9 max-w-xs rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
            >
              {runsData?.runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.question.slice(0, 48)} ({formatMs(r.totalLatencyMs)})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-12">
        <Surface className="h-[520px] overflow-hidden lg:col-span-8">
          <ReactFlow
            nodes={nodes}
            edges={BASE_EDGES}
            fitView
            onNodeClick={(_e, node) => setSelectedNodeId(node.id as AgentNodeName)}
          >
            <Background color={theme === 'dark' ? '#1e293b' : '#e2e8f0'} gap={20} />
            <Controls />
          </ReactFlow>
        </Surface>

        <Surface className="p-5 lg:col-span-4">
          <h2 className="font-display text-base font-semibold text-slate-950 dark:text-white">
            {GRAPH_COORDS[selectedNodeId].title}
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {GRAPH_COORDS[selectedNodeId].role}
          </p>

          {selectedStep ? (
            <div className="mt-5 space-y-3 text-xs">
              <div className="flex justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                <span className="text-slate-500">Duration</span>
                <span className="font-mono tabular-nums">{formatMs(selectedStep.durationMs)}</span>
              </div>
              <div className="flex justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                <span className="text-slate-500">Tokens (in / out)</span>
                <span className="font-mono tabular-nums">
                  {selectedStep.inputTokens} / {selectedStep.outputTokens}
                </span>
              </div>
              {selectedStep.model && (
                <div className="flex justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                  <span className="text-slate-500">Model</span>
                  <span className="font-mono">{selectedStep.model}</span>
                </div>
              )}
              {selectedStep.promptVersion && (
                <div className="flex justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
                  <span className="text-slate-500">Prompt Version</span>
                  <span className="font-mono">{selectedStep.promptVersion}</span>
                </div>
              )}
              <div>
                <p className="text-slate-500">Execution Summary</p>
                <p className="mt-1 leading-relaxed text-slate-800 dark:text-slate-200">
                  {selectedStep.summary}
                </p>
              </div>
            </div>
          ) : (
            <p className="mt-5 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
              {runDetail
                ? `This node was not executed on the selected run (route: ${runDetail.run.route ?? 'direct'}). Select a highlighted green node to inspect its real duration, tokens, and model.`
                : 'Run an investigation in Workspace to light up nodes with real latency, token usage, and model routing metadata.'}
            </p>
          )}
        </Surface>
      </div>
    </div>
  );
}
