import { z } from 'zod';
import {
  ConnectorModel,
  EvalCaseModel,
  EvalResultModel,
  MemoryModel,
  SessionModel,
  type IEvalCaseOutcome,
} from '../db/models.ts';
import { getActiveAIRuntime } from '../ai/registry.ts';
import { buildEvalJudgePrompt } from '../ai/prompts/index.ts';
import { runNexusAgent } from '../agent/graph.ts';
import { invokeMcpTool } from '../mcp/client.ts';
import type { ConnectorProvider } from '../../../shared/schemas.ts';

const EvalJudgeOutputSchema = z.object({
  groundedness: z.number().min(0).max(1),
  passed: z.boolean(),
  reasoning: z.string(),
});

const GeneratedEvalSetSchema = z.object({
  cases: z
    .array(
      z.object({
        question: z.string().min(8),
        expectedFacts: z.array(z.string().min(3)).min(1),
        expectedSources: z.array(z.enum(['gmail', 'notion', 'jira'])).default([]),
        tags: z.array(z.string()).default([]),
      }),
    )
    .min(1)
    .max(8),
});

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx]);
}

export async function generateGoldenCasesFromWorkspace(userId: string) {
  const connectors = await ConnectorModel.find({ userId, status: 'connected' }).lean();
  const memories = await MemoryModel.find({ userId }).sort({ importance: -1 }).limit(10).lean();

  const workspaceSnippets: string[] = [];
  const connectedProviders = connectors.map((c) => c.provider as ConnectorProvider);

  for (const provider of connectedProviders) {
    try {
      if (provider === 'gmail') {
        const res = await invokeMcpTool({
          userId,
          provider: 'gmail',
          toolName: 'search_messages',
          rawArgs: { query: 'newer_than:60d', max: 5 },
        });
        workspaceSnippets.push(`GMAIL:\n${JSON.stringify(res.data).slice(0, 2200)}`);
      } else if (provider === 'notion') {
        const res = await invokeMcpTool({
          userId,
          provider: 'notion',
          toolName: 'search_pages',
          rawArgs: { query: '', pageSize: 5 },
        });
        workspaceSnippets.push(`NOTION:\n${JSON.stringify(res.data).slice(0, 2200)}`);
      } else if (provider === 'jira') {
        const res = await invokeMcpTool({
          userId,
          provider: 'jira',
          toolName: 'search_issues',
          rawArgs: { jql: 'ORDER BY updated DESC', maxResults: 5 },
        });
        workspaceSnippets.push(`JIRA:\n${JSON.stringify(res.data).slice(0, 2200)}`);
      }
    } catch {
      // ignore single connector failure during case discovery
    }
  }

  if (memories.length > 0) {
    workspaceSnippets.push(
      `LONG-TERM MEMORIES:\n${memories.map((m) => `- [${m.type}] ${m.content}`).join('\n')}`,
    );
  }

  if (workspaceSnippets.length === 0) {
    throw new Error(
      'Connect at least one live source (Gmail, Notion, Jira) or save at least one long-term memory before generating golden evaluation cases.',
    );
  }

  const aiRuntime = getActiveAIRuntime();
  const res = await aiRuntime.primary.structured(
    {
      model: aiRuntime.modelSmart,
      systemInstruction:
        'You generate realistic evaluation test cases strictly grounded in the provided live workspace snippets and user memories. Do not invent facts or entities.',
      messages: [
        {
          role: 'user',
          content: `Create 3-5 concrete evaluation questions with expected verifiable facts from this user's real workspace:\n\n${workspaceSnippets.join('\n\n')}`,
        },
      ],
    },
    GeneratedEvalSetSchema,
    '{ cases: [{ question: string, expectedFacts: string[], expectedSources: ("gmail"|"notion"|"jira")[], tags: string[] }] }',
  );

  const created = await EvalCaseModel.insertMany(
    res.data.cases.map((c) => ({
      userId,
      question: c.question,
      expectedFacts: c.expectedFacts,
      expectedSources: c.expectedSources,
      tags: c.tags,
      generatedFromWorkspace: true,
    })),
  );

  return created;
}

export async function executeEvalSuite(userId: string, suiteName = 'Workspace Golden Set') {
  const cases = await EvalCaseModel.find({ userId }).sort({ createdAt: 1 }).exec();
  if (cases.length === 0) {
    throw new Error('No evaluation cases exist yet. Add cases or generate them from your connected workspace.');
  }

  const aiRuntime = getActiveAIRuntime();
  const evalSession = await SessionModel.create({
    userId,
    title: `Eval Run — ${new Date().toISOString().slice(0, 16)}`,
  });

  const outcomes: IEvalCaseOutcome[] = [];

  for (const evalCase of cases) {
    const runResult = await runNexusAgent({
      userId,
      sessionId: String(evalSession._id),
      question: evalCase.question,
      emit: () => {},
    });

    const expectedToolTarget = Math.max(1, evalCase.expectedSources.length || 1);
    const toolEfficiency =
      runResult.toolCallCount === 0
        ? evalCase.expectedSources.length === 0
          ? 1
          : 0.4
        : Number(Math.min(1, expectedToolTarget / Math.max(1, runResult.toolCallCount)).toFixed(4));

    const judgeRes = await aiRuntime.primary.structured(
      {
        model: aiRuntime.modelFast,
        systemInstruction: buildEvalJudgePrompt(),
        thinkingLevel: 'LOW',
        messages: [
          {
            role: 'user',
            content:
              `Question: ${evalCase.question}\n` +
              `Expected Facts:\n- ${evalCase.expectedFacts.join('\n- ')}\n\n` +
              `Retrieved Evidence:\n${runResult.evidence
                .map((e) => `[${e.citationIndex}] (${e.source}) ${e.title}: ${e.snippet.slice(0, 400)}`)
                .join('\n')}\n\n` +
              `Final Agent Answer:\n${runResult.answer}`,
          },
        ],
      },
      EvalJudgeOutputSchema,
      '{ groundedness: number, passed: boolean, reasoning: string }',
    );

    const passed = judgeRes.data.passed && runResult.citationAccuracy >= 0.9;

    outcomes.push({
      caseId: String(evalCase._id),
      question: evalCase.question,
      runId: runResult.runId,
      passed,
      citationAccuracy: runResult.citationAccuracy,
      groundedness: judgeRes.data.groundedness,
      toolCallCount: runResult.toolCallCount,
      toolEfficiency,
      latencyMs: runResult.totalLatencyMs,
      costUsd: runResult.totalCostUsd,
      judgeReasoning: judgeRes.data.reasoning,
    });
  }

  const totalCases = outcomes.length;
  const passedCases = outcomes.filter((o) => o.passed).length;
  const avgCitationAccuracy = Number(
    (outcomes.reduce((s, o) => s + o.citationAccuracy, 0) / totalCases).toFixed(4),
  );
  const avgGroundedness = Number(
    (outcomes.reduce((s, o) => s + o.groundedness, 0) / totalCases).toFixed(4),
  );
  const avgToolEfficiency = Number(
    (outcomes.reduce((s, o) => s + o.toolEfficiency, 0) / totalCases).toFixed(4),
  );
  const latencies = outcomes.map((o) => o.latencyMs);
  const avgCostUsd = Number(
    (outcomes.reduce((s, o) => s + o.costUsd, 0) / totalCases).toFixed(6),
  );

  const saved = await EvalResultModel.create({
    userId,
    suiteName,
    totalCases,
    passedCases,
    avgCitationAccuracy,
    avgGroundedness,
    avgToolEfficiency,
    latencyP50Ms: percentile(latencies, 50),
    latencyP95Ms: percentile(latencies, 95),
    avgCostUsd,
    outcomes,
  });

  return saved;
}
