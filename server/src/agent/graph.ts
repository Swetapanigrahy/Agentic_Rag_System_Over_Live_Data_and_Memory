import crypto from 'node:crypto';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { Types } from 'mongoose';
import {
  AgentPlanSchema,
  CitationVerifierOutputSchema,
  EvidenceGradeOutputSchema,
  MemoryWriterOutputSchema,
  QueryRewriteOutputSchema,
  RouterOutputSchema,
  type AgentNodeName,
  type AgentPlan,
  type CitationVerifierOutput,
  type ConnectorProvider,
  type EvidenceGradeOutput,
  type EvidenceItem,
  type PlanSubQuestion,
  type QueryRewriteOutput,
  type RouterOutput,
  type SSEEvent,
} from '../../../shared/schemas.ts';
import { getEnv } from '../config/env.ts';
import {
  ConnectorModel,
  EvidenceModel,
  MessageModel,
  RunModel,
  RunStepModel,
  SessionModel,
  ToolCallModel,
  UserModel,
} from '../db/models.ts';
import { getActiveAIRuntime, type ActiveAIRuntime } from '../ai/registry.ts';
import {
  BudgetExceededError,
  executeWithRetryAndFallback,
  RunBudgetTracker,
} from '../ai/reliability.ts';
import {
  buildGraderPrompt,
  buildMemoryWriterPrompt,
  buildPlannerPrompt,
  buildRewritePrompt,
  buildRouterPrompt,
  buildSynthesizerPrompt,
  buildVerifierPrompt,
  PROMPT_VERSIONS,
  type PromptContext,
} from '../ai/prompts/index.ts';
import { RunTracer } from '../ai/tracing.ts';
import { invokeMcpTool, type McpToolExecutionResult } from '../mcp/client.ts';
import {
  retrieveRelevantMemories,
  writeStructuredMemories,
  type RetrievedMemoryItem,
} from '../memory/memoryService.ts';
import { frameUntrustedEvidence, scanForPromptInjection } from '../security/promptGuard.ts';
import {
  mergeDeterministicAndLlmVerification,
  runDeterministicCitationAudit,
} from './citationAudit.ts';

export type McpExecutorFn = (params: {
  userId: string;
  provider: ConnectorProvider;
  toolName: string;
  rawArgs: Record<string, unknown>;
}) => Promise<McpToolExecutionResult>;

export interface RunAgentOptions {
  userId: string;
  sessionId: string;
  question: string;
  timezone?: string;
  signal?: AbortSignal;
  emit: (event: SSEEvent) => void;
  // Dependency injection strictly for automated integration tests (recorded fixtures)
  aiRuntimeOverride?: ActiveAIRuntime;
  mcpExecutorOverride?: McpExecutorFn;
  connectedSourcesOverride?: ConnectorProvider[];
}

export interface RunAgentResult {
  runId: string;
  messageId: string;
  answer: string;
  plan?: AgentPlan;
  evidence: EvidenceItem[];
  verification?: CitationVerifierOutput;
  totalLatencyMs: number;
  totalTokens: number;
  totalCostUsd: number;
  citationAccuracy: number;
  toolCallCount: number;
  langsmithUrl?: string;
}

const MAX_REPLAN_ITERATIONS = 3;

function normalizeToolResultToEvidence(
  source: ConnectorProvider | 'memory',
  toolName: string,
  payload: Record<string, unknown>,
  startCitationIndex: number,
): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  let nextIdx = startCitationIndex;

  if (source === 'gmail') {
    const rawList = Array.isArray(payload.items)
      ? payload.items
      : Array.isArray(payload.messages)
        ? payload.messages
        : [];
    for (const raw of rawList as Array<Record<string, unknown>>) {
      const snippet = String(raw.snippet ?? raw.body ?? '').trim();
      if (!snippet) continue;
      const scan = scanForPromptInjection(snippet);
      items.push({
        citationIndex: nextIdx++,
        id: `ev_${crypto.randomBytes(4).toString('hex')}`,
        source: 'gmail',
        externalId: String(raw.threadId ?? raw.id ?? toolName),
        title: String(raw.subject ?? 'Gmail Message'),
        snippet: scan.sanitizedText.slice(0, 1200),
        url: typeof raw.url === 'string' ? raw.url : undefined,
        author: typeof raw.from === 'string' ? raw.from : undefined,
        timestamp: typeof raw.date === 'string' ? raw.date : undefined,
        relevanceScore: 0.78,
        freshnessScore: 0.95,
        injectionFlagged: scan.flagged,
      });
    }
  } else if (source === 'notion') {
    const rawList = Array.isArray(payload.items)
      ? payload.items
      : Array.isArray(payload.rows)
        ? payload.rows
        : payload.content
          ? [payload]
          : [];
    for (const raw of rawList as Array<Record<string, unknown>>) {
      const snippet = String(
        raw.content ??
          (raw.properties ? JSON.stringify(raw.properties).slice(0, 900) : `Notion page: ${raw.title}`),
      ).trim();
      const scan = scanForPromptInjection(snippet);
      items.push({
        citationIndex: nextIdx++,
        id: `ev_${crypto.randomBytes(4).toString('hex')}`,
        source: 'notion',
        externalId: String(raw.id ?? toolName),
        title: String(raw.title ?? 'Notion Page'),
        snippet: scan.sanitizedText.slice(0, 1400),
        url: typeof raw.url === 'string' ? raw.url : undefined,
        timestamp: typeof raw.lastEditedTime === 'string' ? raw.lastEditedTime : undefined,
        relevanceScore: 0.8,
        freshnessScore: 0.92,
        injectionFlagged: scan.flagged,
      });
    }
  } else if (source === 'jira') {
    const rawList = Array.isArray(payload.items)
      ? payload.items
      : payload.key
        ? [payload]
        : Array.isArray(payload.projects)
          ? payload.projects
          : [];
    for (const raw of rawList as Array<Record<string, unknown>>) {
      const parts: string[] = [];
      if (raw.status) parts.push(`Status: ${raw.status}`);
      if (raw.priority) parts.push(`Priority: ${raw.priority}`);
      if (raw.assignee) parts.push(`Assignee: ${raw.assignee}`);
      if (raw.description) parts.push(String(raw.description));
      if (Array.isArray(raw.comments) && raw.comments.length > 0) {
        parts.push(
          'Comments: ' +
            (raw.comments as Array<Record<string, unknown>>)
              .map((c) => `${c.author ?? 'User'} (${c.created ?? ''}): ${c.body ?? ''}`)
              .join(' | '),
        );
      }
      if (Array.isArray(raw.changelog) && raw.changelog.length > 0) {
        parts.push(
          'Changelog: ' +
            (raw.changelog as Array<Record<string, unknown>>)
              .slice(-5)
              .map((h) => JSON.stringify(h))
              .join(' ; '),
        );
      }
      const snippet = parts.join('\n').trim() || JSON.stringify(raw).slice(0, 800);
      const scan = scanForPromptInjection(snippet);
      items.push({
        citationIndex: nextIdx++,
        id: `ev_${crypto.randomBytes(4).toString('hex')}`,
        source: 'jira',
        externalId: String(raw.key ?? raw.id ?? toolName),
        title: raw.key ? `${raw.key}: ${String(raw.summary ?? raw.name ?? '')}` : String(raw.name ?? 'Jira Item'),
        snippet: scan.sanitizedText.slice(0, 1400),
        url: typeof raw.url === 'string' ? raw.url : undefined,
        author: typeof raw.assignee === 'string' ? raw.assignee : undefined,
        timestamp: typeof raw.updated === 'string' ? raw.updated : undefined,
        relevanceScore: 0.85,
        freshnessScore: 0.96,
        injectionFlagged: scan.flagged,
      });
    }
  }

  return items;
}

// ============================================================================
// LangGraph State Annotation
// ============================================================================
const AgentStateAnnotation = Annotation.Root({
  question: Annotation<string>(),
  routeOutput: Annotation<RouterOutput | undefined>(),
  retrievedMemories: Annotation<RetrievedMemoryItem[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  sessionSummary: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => '',
  }),
  recentTurns: Annotation<Array<{ role: 'user' | 'assistant'; content: string }>>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  rewriteOutput: Annotation<QueryRewriteOutput | undefined>(),
  plan: Annotation<AgentPlan | undefined>(),
  iteration: Annotation<number>({
    reducer: (_prev, next) => next,
    default: () => 0,
  }),
  evidence: Annotation<EvidenceItem[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
  gradeOutput: Annotation<EvidenceGradeOutput | undefined>(),
  draftAnswer: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => '',
  }),
  finalAnswer: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => '',
  }),
  verification: Annotation<CitationVerifierOutput | undefined>(),
  toolCallCount: Annotation<number>({
    reducer: (_prev, next) => next,
    default: () => 0,
  }),
  memoriesWrittenIds: Annotation<string[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
});

type AgentGraphState = typeof AgentStateAnnotation.State;

export async function runNexusAgent(options: RunAgentOptions): Promise<RunAgentResult> {
  const runStartedAt = Date.now();
  const env = getEnv();
  const aiRuntime = options.aiRuntimeOverride ?? getActiveAIRuntime();
  const mcpExecutor = options.mcpExecutorOverride ?? invokeMcpTool;

  const user = await UserModel.findById(options.userId);
  const timezone = options.timezone ?? user?.timezone ?? 'UTC';
  const redactPii = user?.piiRedactionEnabled ?? true;

  // Compute user's real daily spend from MongoDB
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
  const dailyRuns = await RunModel.aggregate<{ total: number }>([
    {
      $match: {
        userId: new Types.ObjectId(options.userId),
        createdAt: { $gte: startOfDay },
      },
    },
    { $group: { _id: null, total: { $sum: '$totalCostUsd' } } },
  ]);
  const priorDailySpendUsd = dailyRuns[0]?.total ?? 0;

  const budget = new RunBudgetTracker({
    maxTokensPerRun: env.MAX_TOKENS_PER_RUN,
    maxCostPerRunUsd: env.MAX_COST_PER_RUN_USD,
    dailyLimitUsd: env.DAILY_COST_LIMIT_PER_USER_USD,
    priorDailySpendUsd,
  });
  budget.assertCanContinue();

  // Discover real connected sources for this user
  const connectedConnectors = options.connectedSourcesOverride
    ? options.connectedSourcesOverride.map((provider) => ({ provider }))
    : await ConnectorModel.find({ userId: options.userId, status: 'connected' }).select('provider').lean();
  const connectedSources = connectedConnectors.map((c) => c.provider as ConnectorProvider);

  const promptCtx: PromptContext = {
    currentDateIso: new Date().toISOString().slice(0, 10),
    timezone,
    connectedSources,
  };

  const tracer = new RunTracer({ redactPii });
  const langsmithUrl = tracer.getLangSmithUrl();

  // Persist user message and create Run record immediately
  const sessionDoc = await SessionModel.findOne({ _id: options.sessionId, userId: options.userId });
  const recentMessages = await MessageModel.find({
    sessionId: options.sessionId,
    userId: options.userId,
  })
    .sort({ createdAt: -1 })
    .limit(6)
    .lean();

  await MessageModel.create({
    userId: options.userId,
    sessionId: options.sessionId,
    role: 'user',
    content: options.question,
  });

  if (sessionDoc && sessionDoc.title === 'New Investigation') {
    sessionDoc.title = options.question.slice(0, 60);
    sessionDoc.lastActiveAt = new Date();
    await sessionDoc.save();
  }

  const runDoc = await RunModel.create({
    userId: options.userId,
    sessionId: options.sessionId,
    question: options.question,
    status: 'running',
    provider: aiRuntime.primary.name,
    modelFast: aiRuntime.modelFast,
    modelSmart: aiRuntime.modelSmart,
    promptVersions: PROMPT_VERSIONS,
    langsmithRunId: tracer.enabled ? tracer.rootRunId : undefined,
    langsmithUrl,
  });
  const runId = String(runDoc._id);

  await tracer.startRootRun({
    name: 'nexus_mcp_agent_run',
    inputs: {
      question: options.question,
      connectedSources,
      timezone,
    },
    tags: [`provider:${aiRuntime.primary.name}`, `model_smart:${aiRuntime.modelSmart}`],
    metadata: { runId, promptVersions: PROMPT_VERSIONS },
  });

  options.emit({
    type: 'run_started',
    runId,
    sessionId: options.sessionId,
    timestamp: new Date().toISOString(),
    langsmithUrl,
  });

  // Helper to wrap every graph node with timing, SSE events, DB RunStep, and LangSmith child trace
  async function executeNode<T>(
    node: AgentNodeName,
    iteration: number,
    modelUsed: string | undefined,
    promptVersion: string | undefined,
    fn: () => Promise<{
      result: T;
      summary: string;
      inputTokens?: number;
      outputTokens?: number;
      costUsd?: number;
      data?: unknown;
    }>,
  ): Promise<T> {
    if (options.signal?.aborted) {
      throw new Error('Run aborted by user');
    }
    budget.assertCanContinue();

    const startedAt = new Date();
    options.emit({
      type: 'node_start',
      node,
      iteration,
      timestamp: startedAt.toISOString(),
    });

    const out = await fn();
    const endedAt = new Date();
    const durationMs = endedAt.getTime() - startedAt.getTime();
    const tokens = (out.inputTokens ?? 0) + (out.outputTokens ?? 0);

    await RunStepModel.create({
      userId: options.userId,
      runId: runDoc._id,
      node,
      iteration,
      status: 'completed',
      startedAt,
      endedAt,
      durationMs,
      inputTokens: out.inputTokens ?? 0,
      outputTokens: out.outputTokens ?? 0,
      costUsd: out.costUsd ?? 0,
      model: modelUsed,
      promptVersion,
      summary: out.summary,
      outputPayload:
        out.data && typeof out.data === 'object' ? (out.data as Record<string, unknown>) : undefined,
    });

    await tracer.logChildStep({
      name: `node:${node}`,
      runType: node === 'toolExecutor' ? 'tool' : node === 'memoryRetrieve' ? 'retriever' : 'llm',
      inputs: { node, iteration },
      outputs: { summary: out.summary, data: out.data },
      tags: [
        `node:${node}`,
        `provider:${aiRuntime.primary.name}`,
        ...(modelUsed ? [`model:${modelUsed}`] : []),
        ...(promptVersion ? [`prompt:${promptVersion}`] : []),
      ],
      startTime: startedAt.getTime(),
      endTime: endedAt.getTime(),
    });

    options.emit({
      type: 'node_end',
      node,
      iteration,
      durationMs,
      tokens,
      costUsd: out.costUsd ?? 0,
      summary: out.summary,
      data: out.data,
      timestamp: endedAt.toISOString(),
    });

    return out.result;
  }

  // ==========================================================================
  // Build the 9-Node LangGraph.js StateGraph
  // ==========================================================================
  const workflow = new StateGraph(AgentStateAnnotation)
    // 1. ROUTER NODE
    .addNode('router', async (state: AgentGraphState) => {
      const routeOutput = await executeNode(
        'router',
        1,
        aiRuntime.modelFast,
        PROMPT_VERSIONS.router,
        async () => {
          const res = await executeWithRetryAndFallback({
            primary: aiRuntime.primary,
            fallback: aiRuntime.fallback,
            primaryBreaker: aiRuntime.primaryBreaker,
            signal: options.signal,
            operation: (provider) =>
              provider.structured(
                {
                  model: aiRuntime.modelFast,
                  systemInstruction: buildRouterPrompt(promptCtx),
                  thinkingLevel: 'LOW',
                  signal: options.signal,
                  messages: [{ role: 'user', content: state.question }],
                },
                RouterOutputSchema,
                '{ route: "simple" | "multi_hop" | "memory_only" | "chit_chat", reasoning: string, requiresLiveSources: boolean, suggestedSources: ("gmail"|"notion"|"jira")[] }',
              ),
          });
          const costUsd = budget.recordUsage(res.model, res.usage);
          return {
            result: res.data,
            summary: `Routed as "${res.data.route}" — ${res.data.reasoning}`,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
            costUsd,
            data: res.data,
          };
        },
      );
      return { routeOutput };
    })

    // 2. MEMORY RETRIEVE NODE
    .addNode('memoryRetrieve', async (state: AgentGraphState) => {
      const retrievedMemories = await executeNode(
        'memoryRetrieve',
        1,
        aiRuntime.embeddingModel,
        undefined,
        async () => {
          const memories = await retrieveRelevantMemories({
            userId: options.userId,
            query: state.question,
            aiRuntime,
            limit: 6,
          });
          options.emit({
            type: 'memory_used',
            memories: memories.map((m) => ({
              id: m.id,
              type: m.type,
              content: m.content,
              importance: m.importance,
              score: m.score,
            })),
          });
          return {
            result: memories,
            summary:
              memories.length > 0
                ? `Retrieved ${memories.length} relevant long-term ${memories.length === 1 ? 'memory' : 'memories'}`
                : 'No prior long-term memories matched this query',
            data: { count: memories.length, memoryIds: memories.map((m) => m.id) },
          };
        },
      );

      // Add retrieved memories as citable memory evidence items if route is memory_only or relevant
      const memoryEvidence: EvidenceItem[] = retrievedMemories.map((m, i) => ({
        citationIndex: i + 1,
        id: `mem_${m.id}`,
        source: 'memory',
        externalId: m.id,
        title: `Long-Term ${m.type.charAt(0).toUpperCase() + m.type.slice(1)} Memory`,
        snippet: m.content,
        timestamp: m.createdAt,
        relevanceScore: m.score,
        freshnessScore: m.decay,
        injectionFlagged: false,
      }));

      return {
        retrievedMemories,
        evidence: memoryEvidence,
      };
    })

    // 3. QUERY REWRITE NODE
    .addNode('queryRewrite', async (state: AgentGraphState) => {
      const rewriteOutput = await executeNode(
        'queryRewrite',
        1,
        aiRuntime.modelFast,
        PROMPT_VERSIONS.rewrite,
        async () => {
          const memContext = state.retrievedMemories.map((m) => `- [${m.type}] ${m.content}`).join('\n');
          const res = await executeWithRetryAndFallback({
            primary: aiRuntime.primary,
            fallback: aiRuntime.fallback,
            primaryBreaker: aiRuntime.primaryBreaker,
            signal: options.signal,
            operation: (provider) =>
              provider.structured(
                {
                  model: aiRuntime.modelFast,
                  systemInstruction: buildRewritePrompt(promptCtx),
                  thinkingLevel: 'LOW',
                  signal: options.signal,
                  messages: [
                    {
                      role: 'user',
                      content:
                        `Original Question: ${state.question}\n` +
                        `Session Summary: ${state.sessionSummary || 'None'}\n` +
                        `Long-Term Memories:\n${memContext || 'None'}`,
                    },
                  ],
                },
                QueryRewriteOutputSchema,
                '{ rewrittenQuery: string, resolvedTimeRange?: { label: string, startIso?: string, endIso?: string }, expandedTerms: string[], resolvedEntities: string[] }',
              ),
          });
          const costUsd = budget.recordUsage(res.model, res.usage);
          return {
            result: res.data,
            summary: `Rewritten query: "${res.data.rewrittenQuery.slice(0, 120)}"`,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
            costUsd,
            data: res.data,
          };
        },
      );
      return { rewriteOutput };
    })

    // 4. PLANNER NODE
    .addNode('planner', async (state: AgentGraphState) => {
      const nextIteration = state.iteration + 1;
      const plan = await executeNode(
        'planner',
        nextIteration,
        aiRuntime.modelSmart,
        PROMPT_VERSIONS.planner,
        async () => {
          const priorFindings = state.evidence
            .slice(0, 10)
            .map((e) => `[${e.source}:${e.externalId}] ${e.title}: ${e.snippet.slice(0, 220)}`)
            .join('\n');

          const res = await executeWithRetryAndFallback({
            primary: aiRuntime.primary,
            fallback: aiRuntime.fallback,
            primaryBreaker: aiRuntime.primaryBreaker,
            signal: options.signal,
            operation: (provider) =>
              provider.structured(
                {
                  model: aiRuntime.modelSmart,
                  systemInstruction: buildPlannerPrompt(promptCtx),
                  thinkingLevel: 'MEDIUM',
                  signal: options.signal,
                  messages: [
                    {
                      role: 'user',
                      content:
                        `Question: ${state.rewriteOutput?.rewrittenQuery ?? state.question}\n` +
                        `Iteration: ${nextIteration} of ${MAX_REPLAN_ITERATIONS}\n` +
                        (state.gradeOutput?.replanHint
                          ? `Re-plan hint from Evidence Grader: ${state.gradeOutput.replanHint}\n`
                          : '') +
                        (priorFindings ? `Prior Evidence Collected:\n${priorFindings}\n` : ''),
                    },
                  ],
                },
                AgentPlanSchema,
                '{ goal: string, strategy: string, requiresCrossSourceSynthesis: boolean, subQuestions: [{ id, question, targetSource, toolName, toolArgs, dependsOn, parallelizable, rationale }] }',
              ),
          });
          const costUsd = budget.recordUsage(res.model, res.usage);
          options.emit({ type: 'plan', plan: res.data, iteration: nextIteration });
          return {
            result: res.data,
            summary: `Planned ${res.data.subQuestions.length} sub-questions (${res.data.strategy.slice(0, 100)})`,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
            costUsd,
            data: res.data,
          };
        },
      );
      return { plan, iteration: nextIteration };
    })

    // 5. TOOL EXECUTOR NODE (Parallel independent waves, sequential dependent waves, per-tool isolation)
    .addNode('toolExecutor', async (state: AgentGraphState) => {
      const subQuestions = state.plan?.subQuestions ?? [];
      let newEvidence: EvidenceItem[] = [...state.evidence];
      let executedCount = state.toolCallCount;

      await executeNode('toolExecutor', state.iteration, undefined, undefined, async () => {
        const completedIds = new Set<string>();
        const remaining = [...subQuestions];
        let hopOutputs = 0;

        // Wave-based DAG execution (parallel when dependencies are met & parallelizable)
        while (remaining.length > 0) {
          const ready = remaining.filter((sq) =>
            sq.dependsOn.every((dep) => completedIds.has(dep)),
          );
          const batch = ready.length > 0 ? ready : [remaining[0]];

          for (const sq of batch) {
            const idx = remaining.indexOf(sq);
            if (idx >= 0) remaining.splice(idx, 1);
          }

          const runOneSubQuestion = async (sq: PlanSubQuestion) => {
            const toolCallId = crypto.randomUUID();
            executedCount += 1;

            options.emit({
              type: 'tool_call',
              toolCallId,
              source: sq.targetSource,
              toolName: sq.toolName,
              args: sq.toolArgs,
              status: 'running',
            });

            const started = Date.now();
            try {
              if (sq.targetSource === 'memory') {
                const memQuery = String(sq.toolArgs.query ?? sq.question);
                const mems = await retrieveRelevantMemories({
                  userId: options.userId,
                  query: memQuery,
                  aiRuntime,
                  limit: 5,
                });
                const durationMs = Date.now() - started;
                await ToolCallModel.create({
                  userId: options.userId,
                  runId: runDoc._id,
                  source: 'memory',
                  toolName: 'search_memory',
                  args: { query: memQuery },
                  status: 'completed',
                  durationMs,
                  resultCount: mems.length,
                  outputPreview: { count: mems.length },
                });
                options.emit({
                  type: 'tool_call',
                  toolCallId,
                  source: 'memory',
                  toolName: 'search_memory',
                  args: { query: memQuery },
                  status: 'completed',
                  durationMs,
                  resultCount: mems.length,
                });
                for (const m of mems) {
                  if (!newEvidence.some((e) => e.externalId === m.id && e.source === 'memory')) {
                    newEvidence.push({
                      citationIndex: newEvidence.length + 1,
                      id: `mem_${m.id}`,
                      source: 'memory',
                      externalId: m.id,
                      title: `Long-Term ${m.type} Memory`,
                      snippet: m.content,
                      timestamp: m.createdAt,
                      relevanceScore: m.score,
                      freshnessScore: m.decay,
                      injectionFlagged: false,
                    });
                  }
                }
                hopOutputs += mems.length;
                return;
              }

              // Real MCP tool call for gmail / notion / jira
              const mcpResult = await mcpExecutor({
                userId: options.userId,
                provider: sq.targetSource,
                toolName: sq.toolName,
                rawArgs: sq.toolArgs,
              });

              const extracted = normalizeToolResultToEvidence(
                sq.targetSource,
                sq.toolName,
                mcpResult.data,
                newEvidence.length + 1,
              );

              for (const item of extracted) {
                if (
                  !newEvidence.some(
                    (e) => e.source === item.source && e.externalId === item.externalId,
                  )
                ) {
                  item.citationIndex = newEvidence.length + 1;
                  newEvidence.push(item);
                }
              }

              await ToolCallModel.create({
                userId: options.userId,
                runId: runDoc._id,
                source: sq.targetSource,
                toolName: sq.toolName,
                args: sq.toolArgs,
                status: 'completed',
                durationMs: mcpResult.durationMs,
                resultCount: extracted.length,
                outputPreview: {
                  transport: mcpResult.transportMode,
                  resultCount: extracted.length,
                },
              });

              options.emit({
                type: 'tool_call',
                toolCallId,
                source: sq.targetSource,
                toolName: sq.toolName,
                args: sq.toolArgs,
                status: 'completed',
                durationMs: mcpResult.durationMs,
                resultCount: extracted.length,
              });
              hopOutputs += extracted.length;
            } catch (toolErr) {
              const errMsg = toolErr instanceof Error ? toolErr.message : 'Tool execution error';
              const durationMs = Date.now() - started;
              await ToolCallModel.create({
                userId: options.userId,
                runId: runDoc._id,
                source: sq.targetSource,
                toolName: sq.toolName,
                args: sq.toolArgs,
                status: 'error',
                durationMs,
                resultCount: 0,
                errorMessage: errMsg,
              });
              options.emit({
                type: 'tool_call',
                toolCallId,
                source: sq.targetSource,
                toolName: sq.toolName,
                args: sq.toolArgs,
                status: 'error',
                durationMs,
                error: errMsg,
              });
            }
          };

          const allParallel = batch.every((sq) => sq.parallelizable);
          if (allParallel && batch.length > 1) {
            await Promise.all(batch.map(runOneSubQuestion));
          } else {
            for (const sq of batch) {
              await runOneSubQuestion(sq);
            }
          }

          for (const sq of batch) {
            completedIds.add(sq.id);
          }
        }

        return {
          result: newEvidence,
          summary: `Executed ${subQuestions.length} tool ${subQuestions.length === 1 ? 'call' : 'calls'}; gathered ${hopOutputs} evidence items`,
          data: { toolCalls: subQuestions.length, evidenceCount: newEvidence.length },
        };
      });

      return { evidence: newEvidence, toolCallCount: executedCount };
    })

    // 6. EVIDENCE GRADER NODE (Relevance, freshness, contradictions, re-plan trigger)
    .addNode('evidenceGrader', async (state: AgentGraphState) => {
      let filteredEvidence = state.evidence;
      const gradeOutput = await executeNode(
        'evidenceGrader',
        state.iteration,
        aiRuntime.modelFast,
        PROMPT_VERSIONS.grader,
        async () => {
          if (state.evidence.length === 0) {
            const emptyGrade: EvidenceGradeOutput = {
              sufficient: connectedSources.length === 0,
              overallRelevance: 0,
              keptEvidenceIds: [],
              droppedEvidenceIds: [],
              contradictions: [],
              gaps:
                connectedSources.length === 0
                  ? ['No live data connectors (Gmail, Notion, Jira) are currently connected.']
                  : ['No matching records returned in this hop.'],
              shouldReplan: false,
            };
            options.emit({
              type: 'evidence',
              items: [],
              contradictions: emptyGrade.contradictions,
              gaps: emptyGrade.gaps,
            });
            return {
              result: emptyGrade,
              summary: 'No evidence retrieved to grade',
              data: emptyGrade,
            };
          }

          const evidenceBlock = state.evidence
            .map((e) => {
              const framed = frameUntrustedEvidence(
                e.citationIndex,
                e.source,
                e.title,
                e.snippet,
                e.timestamp,
              );
              return `ID=${e.id}\n${framed.framed}`;
            })
            .join('\n\n');

          const res = await executeWithRetryAndFallback({
            primary: aiRuntime.primary,
            fallback: aiRuntime.fallback,
            primaryBreaker: aiRuntime.primaryBreaker,
            signal: options.signal,
            operation: (provider) =>
              provider.structured(
                {
                  model: aiRuntime.modelFast,
                  systemInstruction: buildGraderPrompt(promptCtx),
                  thinkingLevel: 'LOW',
                  signal: options.signal,
                  messages: [
                    {
                      role: 'user',
                      content:
                        `Question: ${state.rewriteOutput?.rewrittenQuery ?? state.question}\n` +
                        `Iteration: ${state.iteration} of ${MAX_REPLAN_ITERATIONS}\n\n` +
                        `Retrieved Evidence:\n${evidenceBlock}`,
                    },
                  ],
                },
                EvidenceGradeOutputSchema,
                '{ sufficient: boolean, overallRelevance: number, keptEvidenceIds: string[], droppedEvidenceIds: string[], contradictions: string[], gaps: string[], shouldReplan: boolean, replanHint?: string }',
              ),
          });
          const costUsd = budget.recordUsage(res.model, res.usage);

          const keptSet = new Set(res.data.keptEvidenceIds);
          const kept =
            keptSet.size > 0
              ? state.evidence.filter((e) => keptSet.has(e.id))
              : state.evidence;

          // Re-index kept evidence sequentially 1..N for clean inline citations
          filteredEvidence = kept.map((item, idx) => ({
            ...item,
            citationIndex: idx + 1,
          }));

          options.emit({
            type: 'evidence',
            items: filteredEvidence,
            contradictions: res.data.contradictions,
            gaps: res.data.gaps,
          });

          return {
            result: res.data,
            summary: `Kept ${filteredEvidence.length}/${state.evidence.length} items (relevance ${(
              res.data.overallRelevance * 100
            ).toFixed(0)}%)${res.data.shouldReplan && state.iteration < MAX_REPLAN_ITERATIONS ? ' — triggering re-plan' : ''}`,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
            costUsd,
            data: res.data,
          };
        },
      );

      return { gradeOutput, evidence: filteredEvidence };
    })

    // 7. SYNTHESIZER NODE (Streams real tokens via SSE with AbortController)
    .addNode('synthesizer', async (state: AgentGraphState) => {
      const draftAnswer = await executeNode(
        'synthesizer',
        state.iteration || 1,
        aiRuntime.modelSmart,
        PROMPT_VERSIONS.synthesizer,
        async () => {
          const evidenceXml = state.evidence
            .map(
              (e) =>
                frameUntrustedEvidence(
                  e.citationIndex,
                  e.source,
                  e.title,
                  e.snippet,
                  e.timestamp,
                ).framed,
            )
            .join('\n\n');

          const recentHistoryText = state.recentTurns
            .map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content.slice(0, 400)}`)
            .join('\n');

          const contradictionsText =
            state.gradeOutput?.contradictions?.length
              ? `Detected Contradictions:\n- ${state.gradeOutput.contradictions.join('\n- ')}\n`
              : '';
          const gapsText =
            state.gradeOutput?.gaps?.length
              ? `Known Gaps:\n- ${state.gradeOutput.gaps.join('\n- ')}\n`
              : '';

          const userPrompt =
            `User Question: ${state.question}\n` +
            (state.rewriteOutput?.rewrittenQuery
              ? `Clarified Question: ${state.rewriteOutput.rewrittenQuery}\n`
              : '') +
            `Connected Sources: ${connectedSources.length > 0 ? connectedSources.join(', ') : 'none'}\n` +
            (state.sessionSummary ? `Session Summary: ${state.sessionSummary}\n` : '') +
            (recentHistoryText ? `Recent Conversation:\n${recentHistoryText}\n` : '') +
            contradictionsText +
            gapsText +
            `\nRetrieved Evidence:\n${evidenceXml || 'No retrieved evidence items available.'}`;

          let streamedText = '';
          let usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
          let modelUsed = aiRuntime.modelSmart;

          const generator = aiRuntime.primary.stream({
            model: aiRuntime.modelSmart,
            systemInstruction: buildSynthesizerPrompt(promptCtx),
            thinkingLevel: 'MEDIUM',
            signal: options.signal,
            messages: [{ role: 'user', content: userPrompt }],
          });

          while (true) {
            const next = await generator.next();
            if (next.done) {
              usage = next.value.usage;
              modelUsed = next.value.model;
              streamedText = next.value.text || streamedText;
              break;
            }
            if (next.value.text) {
              streamedText += next.value.text;
              options.emit({ type: 'token', text: next.value.text });
            }
          }

          const costUsd = budget.recordUsage(modelUsed, usage);
          return {
            result: streamedText,
            summary: `Synthesized ${streamedText.length} chars citing ${state.evidence.length} sources`,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            costUsd,
          };
        },
      );

      return { draftAnswer, finalAnswer: draftAnswer };
    })

    // 8. CITATION VERIFIER NODE
    .addNode('citationVerifier', async (state: AgentGraphState) => {
      let finalAnswer = state.draftAnswer;
      let verification: CitationVerifierOutput;

      await executeNode(
        'citationVerifier',
        1,
        aiRuntime.modelSmart,
        PROMPT_VERSIONS.verifier,
        async () => {
          const detOnly = runDeterministicCitationAudit(state.draftAnswer, state.evidence);

          if (state.evidence.length === 0 || detOnly.referencedIndices.length === 0) {
            verification = {
              verified: detOnly.invalidIndices.length === 0,
              citationAccuracy: detOnly.deterministicAccuracy,
              checks: [],
              unsupportedClaims: detOnly.invalidIndices.map(
                (i) => `Removed unsupported citation [${i}]`,
              ),
            };
            finalAnswer = detOnly.cleanedAnswer;
            options.emit({ type: 'verification', result: verification });
            return {
              result: verification,
              summary: `Deterministic check passed (${(verification.citationAccuracy * 100).toFixed(0)}%)`,
              data: verification,
            };
          }

          const evidenceXml = state.evidence
            .map(
              (e) =>
                frameUntrustedEvidence(
                  e.citationIndex,
                  e.source,
                  e.title,
                  e.snippet,
                  e.timestamp,
                ).framed,
            )
            .join('\n\n');

          const res = await executeWithRetryAndFallback({
            primary: aiRuntime.primary,
            fallback: aiRuntime.fallback,
            primaryBreaker: aiRuntime.primaryBreaker,
            signal: options.signal,
            operation: (provider) =>
              provider.structured(
                {
                  model: aiRuntime.modelSmart,
                  systemInstruction: buildVerifierPrompt(),
                  thinkingLevel: 'LOW',
                  signal: options.signal,
                  messages: [
                    {
                      role: 'user',
                      content: `Draft Answer:\n${state.draftAnswer}\n\nEvidence:\n${evidenceXml}`,
                    },
                  ],
                },
                CitationVerifierOutputSchema,
                '{ verified: boolean, citationAccuracy: number, checks: [{ claim, citationIndex, supported, reason }], unsupportedClaims: string[], revisedAnswer?: string }',
              ),
          });
          const costUsd = budget.recordUsage(res.model, res.usage);

          const merged = mergeDeterministicAndLlmVerification(
            state.draftAnswer,
            state.evidence,
            res.data,
          );
          finalAnswer = merged.finalAnswer;
          verification = merged.verification;

          options.emit({ type: 'verification', result: verification });

          return {
            result: verification,
            summary: `Verified ${verification.checks.length} claims — citation accuracy ${(
              verification.citationAccuracy * 100
            ).toFixed(0)}%`,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
            costUsd,
            data: verification,
          };
        },
      );

      return { finalAnswer, verification: verification! };
    })

    // 9. MEMORY WRITE NODE (Extract durable facts, dedupe, merge conflicts, update rolling summary)
    .addNode('memoryWrite', async (state: AgentGraphState) => {
      const writtenIds = await executeNode(
        'memoryWrite',
        1,
        aiRuntime.modelFast,
        PROMPT_VERSIONS.memoryWriter,
        async () => {
          const res = await executeWithRetryAndFallback({
            primary: aiRuntime.primary,
            fallback: aiRuntime.fallback,
            primaryBreaker: aiRuntime.primaryBreaker,
            signal: options.signal,
            operation: (provider) =>
              provider.structured(
                {
                  model: aiRuntime.modelFast,
                  systemInstruction: buildMemoryWriterPrompt(promptCtx),
                  thinkingLevel: 'LOW',
                  signal: options.signal,
                  messages: [
                    {
                      role: 'user',
                      content:
                        `Previous Session Summary: ${state.sessionSummary || 'None'}\n` +
                        `User Turn: ${state.question}\n` +
                        `Verified Assistant Answer: ${state.finalAnswer.slice(0, 2000)}`,
                    },
                  ],
                },
                MemoryWriterOutputSchema,
                '{ shouldStore: boolean, memories: [{ type: "semantic"|"episodic"|"entity", content: string, entities: string[], importance: number, supersedesTopic?: string }], sessionSummaryUpdate?: string }',
              ),
          });
          const costUsd = budget.recordUsage(res.model, res.usage);

          const writeOut = await writeStructuredMemories({
            userId: options.userId,
            sessionId: options.sessionId,
            runId,
            aiRuntime,
            candidates: res.data.shouldStore ? res.data.memories : [],
            sessionSummaryUpdate: res.data.sessionSummaryUpdate,
          });

          options.emit({
            type: 'memory_written',
            createdCount: writeOut.createdIds.length,
            mergedCount: writeOut.mergedIds.length,
          });

          return {
            result: [...writeOut.createdIds, ...writeOut.mergedIds],
            summary: `Stored ${writeOut.createdIds.length} new, merged ${writeOut.mergedIds.length} updated memories`,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
            costUsd,
            data: writeOut,
          };
        },
      );

      return { memoriesWrittenIds: writtenIds };
    })

    // ========================================================================
    // Graph Edges & Conditional Routing
    // ========================================================================
    .addEdge(START, 'router')
    .addConditionalEdges('router', (state: AgentGraphState) => {
      if (state.routeOutput?.route === 'chit_chat') {
        return 'synthesizer';
      }
      return 'memoryRetrieve';
    })
    .addConditionalEdges('memoryRetrieve', (state: AgentGraphState) => {
      if (state.routeOutput?.route === 'memory_only') {
        return 'synthesizer';
      }
      return 'queryRewrite';
    })
    .addEdge('queryRewrite', 'planner')
    .addEdge('planner', 'toolExecutor')
    .addEdge('toolExecutor', 'evidenceGrader')
    .addConditionalEdges('evidenceGrader', (state: AgentGraphState) => {
      if (
        state.gradeOutput?.shouldReplan &&
        state.iteration < MAX_REPLAN_ITERATIONS &&
        connectedSources.length > 0
      ) {
        return 'planner';
      }
      return 'synthesizer';
    })
    .addEdge('synthesizer', 'citationVerifier')
    .addEdge('citationVerifier', 'memoryWrite')
    .addEdge('memoryWrite', END);

  const compiledGraph = workflow.compile();

  try {
    const finalState = await compiledGraph.invoke({
      question: options.question,
      sessionSummary: sessionDoc?.rollingSummary ?? '',
      recentTurns: recentMessages
        .reverse()
        .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content })),
    });

    const totalLatencyMs = Date.now() - runStartedAt;
    const totals = budget.getTotals();
    const citationAccuracy = finalState.verification?.citationAccuracy ?? 1;

    // Persist evidence items for Trace Explorer & Evidence Drawer
    if (finalState.evidence.length > 0) {
      await EvidenceModel.insertMany(
        finalState.evidence.map((e) => ({
          userId: options.userId,
          runId: runDoc._id,
          citationIndex: e.citationIndex,
          evidenceId: e.id,
          source: e.source,
          externalId: e.externalId,
          title: e.title,
          snippet: e.snippet,
          url: e.url,
          author: e.author,
          sourceTimestamp: e.timestamp,
          relevanceScore: e.relevanceScore,
          freshnessScore: e.freshnessScore,
          injectionFlagged: e.injectionFlagged,
          kept: true,
        })),
      );
    }

    const assistantMessage = await MessageModel.create({
      userId: options.userId,
      sessionId: options.sessionId,
      runId: runDoc._id,
      role: 'assistant',
      content: finalState.finalAnswer,
      citations: finalState.evidence.map((e) => ({
        citationIndex: e.citationIndex,
        evidenceId: e.id,
        source: e.source,
        title: e.title,
        snippet: e.snippet,
        url: e.url,
        timestamp: e.timestamp,
        relevanceScore: e.relevanceScore,
      })),
    });

    runDoc.rewrittenQuestion = finalState.rewriteOutput?.rewrittenQuery;
    runDoc.route = finalState.routeOutput?.route;
    runDoc.plan = finalState.plan as unknown as Record<string, unknown>;
    runDoc.answer = finalState.finalAnswer;
    runDoc.status = 'completed';
    runDoc.totalLatencyMs = totalLatencyMs;
    runDoc.inputTokens = totals.inputTokens;
    runDoc.outputTokens = totals.outputTokens;
    runDoc.totalTokens = totals.totalTokens;
    runDoc.totalCostUsd = totals.totalCostUsd;
    runDoc.toolCallCount = finalState.toolCallCount;
    runDoc.replanCount = Math.max(0, finalState.iteration - 1);
    runDoc.citationAccuracy = citationAccuracy;
    runDoc.verificationSummary = finalState.verification as unknown as Record<string, unknown>;
    runDoc.memoriesUsedIds = finalState.retrievedMemories.map((m) => m.id);
    runDoc.memoriesWrittenIds = finalState.memoriesWrittenIds;
    await runDoc.save();

    await tracer.endRootRun({
      outputs: {
        answer: finalState.finalAnswer,
        citationAccuracy,
        totalTokens: totals.totalTokens,
        totalCostUsd: totals.totalCostUsd,
        toolCallCount: finalState.toolCallCount,
      },
    });

    options.emit({
      type: 'run_completed',
      runId,
      messageId: String(assistantMessage._id),
      answer: finalState.finalAnswer,
      totalLatencyMs,
      totalTokens: totals.totalTokens,
      totalCostUsd: totals.totalCostUsd,
      citationAccuracy,
      toolCallCount: finalState.toolCallCount,
      langsmithUrl,
    });

    return {
      runId,
      messageId: String(assistantMessage._id),
      answer: finalState.finalAnswer,
      plan: finalState.plan,
      evidence: finalState.evidence,
      verification: finalState.verification,
      totalLatencyMs,
      totalTokens: totals.totalTokens,
      totalCostUsd: totals.totalCostUsd,
      citationAccuracy,
      toolCallCount: finalState.toolCallCount,
      langsmithUrl,
    };
  } catch (err) {
    const isAborted = Boolean(options.signal?.aborted) || (err instanceof Error && /abort/i.test(err.message));
    const isBudget = err instanceof BudgetExceededError;
    const message = err instanceof Error ? err.message : 'Agent run failed';
    const totals = budget.getTotals();

    runDoc.status = isAborted ? 'aborted' : 'error';
    runDoc.errorMessage = message;
    runDoc.totalLatencyMs = Date.now() - runStartedAt;
    runDoc.inputTokens = totals.inputTokens;
    runDoc.outputTokens = totals.outputTokens;
    runDoc.totalTokens = totals.totalTokens;
    runDoc.totalCostUsd = totals.totalCostUsd;
    await runDoc.save();

    await tracer.endRootRun({ outputs: {}, error: message });

    options.emit({
      type: 'error',
      code: isAborted ? 'ABORTED' : isBudget ? 'BUDGET_EXCEEDED' : 'AGENT_ERROR',
      message,
      recoverable: !isBudget,
    });

    throw err;
  }
}
