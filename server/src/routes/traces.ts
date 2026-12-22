import { Router } from 'express';
import { getDatabaseStatus } from '../db/connect.ts';
import {
  EvidenceModel,
  MemoryModel,
  RunModel,
  RunStepModel,
  ToolCallModel,
} from '../db/models.ts';
import { requireAuth } from '../middleware/auth.ts';

export const tracesRouter = Router();

// Public aggregate metrics strip for Landing page — strictly computed from real DB runs!
// Returns totalRuns: 0 when no runs exist so the UI hides the metrics strip until real data exists.
tracesRouter.get('/stats/public', async (_req, res, next) => {
  try {
    if (!getDatabaseStatus().connected) {
      res.json({ hasData: false, totalRuns: 0 });
      return;
    }
    const agg = await RunModel.aggregate<{
      totalRuns: number;
      avgLatencyMs: number;
      avgCitationAccuracy: number;
      totalToolCalls: number;
      totalTokens: number;
    }>([
      { $match: { status: 'completed' } },
      {
        $group: {
          _id: null,
          totalRuns: { $sum: 1 },
          avgLatencyMs: { $avg: '$totalLatencyMs' },
          avgCitationAccuracy: { $avg: '$citationAccuracy' },
          totalToolCalls: { $sum: '$toolCallCount' },
          totalTokens: { $sum: '$totalTokens' },
        },
      },
    ]);

    const row = agg[0];
    if (!row || row.totalRuns === 0) {
      res.json({ hasData: false, totalRuns: 0 });
      return;
    }

    res.json({
      hasData: true,
      totalRuns: row.totalRuns,
      avgLatencyMs: Math.round(row.avgLatencyMs),
      avgCitationAccuracy: Number((row.avgCitationAccuracy * 100).toFixed(1)),
      totalToolCalls: row.totalToolCalls,
      totalTokens: row.totalTokens,
    });
  } catch (err) {
    next(err);
  }
});

// List authenticated user's runs
tracesRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const runs = await RunModel.find({ userId: req.user!.id })
      .sort({ createdAt: -1 })
      .limit(100)
      .lean();

    res.json({
      runs: runs.map((r) => ({
        id: String(r._id),
        sessionId: String(r.sessionId),
        question: r.question,
        rewrittenQuestion: r.rewrittenQuestion,
        route: r.route,
        status: r.status,
        provider: r.provider,
        modelFast: r.modelFast,
        modelSmart: r.modelSmart,
        totalLatencyMs: r.totalLatencyMs,
        totalTokens: r.totalTokens,
        totalCostUsd: r.totalCostUsd,
        toolCallCount: r.toolCallCount,
        replanCount: r.replanCount,
        citationAccuracy: r.citationAccuracy,
        langsmithUrl: r.langsmithUrl,
        createdAt: r.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// Full trace inspector detail for a single run
tracesRouter.get('/:id', requireAuth, async (req, res, next) => {
  try {
    const run = await RunModel.findOne({ _id: req.params.id, userId: req.user!.id }).lean();
    if (!run) {
      res.status(404).json({ error: 'Run trace not found' });
      return;
    }

    const [steps, toolCalls, evidence, memoriesUsed, memoriesWritten] = await Promise.all([
      RunStepModel.find({ runId: run._id, userId: req.user!.id }).sort({ startedAt: 1 }).lean(),
      ToolCallModel.find({ runId: run._id, userId: req.user!.id }).sort({ createdAt: 1 }).lean(),
      EvidenceModel.find({ runId: run._id, userId: req.user!.id })
        .sort({ citationIndex: 1 })
        .lean(),
      run.memoriesUsedIds?.length
        ? MemoryModel.find({ _id: { $in: run.memoriesUsedIds }, userId: req.user!.id })
            .select('-embedding')
            .lean()
        : Promise.resolve([]),
      run.memoriesWrittenIds?.length
        ? MemoryModel.find({ _id: { $in: run.memoriesWrittenIds }, userId: req.user!.id })
            .select('-embedding')
            .lean()
        : Promise.resolve([]),
    ]);

    res.json({
      run: {
        id: String(run._id),
        sessionId: String(run.sessionId),
        question: run.question,
        rewrittenQuestion: run.rewrittenQuestion,
        route: run.route,
        plan: run.plan,
        answer: run.answer,
        status: run.status,
        errorMessage: run.errorMessage,
        provider: run.provider,
        modelFast: run.modelFast,
        modelSmart: run.modelSmart,
        promptVersions: run.promptVersions,
        totalLatencyMs: run.totalLatencyMs,
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
        totalTokens: run.totalTokens,
        totalCostUsd: run.totalCostUsd,
        toolCallCount: run.toolCallCount,
        replanCount: run.replanCount,
        citationAccuracy: run.citationAccuracy,
        verificationSummary: run.verificationSummary,
        langsmithUrl: run.langsmithUrl,
        createdAt: run.createdAt,
      },
      steps: steps.map((s) => ({
        id: String(s._id),
        node: s.node,
        iteration: s.iteration,
        status: s.status,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
        durationMs: s.durationMs,
        inputTokens: s.inputTokens,
        outputTokens: s.outputTokens,
        costUsd: s.costUsd,
        model: s.model,
        promptVersion: s.promptVersion,
        summary: s.summary,
        outputPayload: s.outputPayload,
      })),
      toolCalls: toolCalls.map((t) => ({
        id: String(t._id),
        source: t.source,
        toolName: t.toolName,
        args: t.args,
        status: t.status,
        durationMs: t.durationMs,
        resultCount: t.resultCount,
        outputPreview: t.outputPreview,
        errorMessage: t.errorMessage,
        createdAt: t.createdAt,
      })),
      evidence: evidence.map((e) => ({
        id: e.evidenceId,
        citationIndex: e.citationIndex,
        source: e.source,
        externalId: e.externalId,
        title: e.title,
        snippet: e.snippet,
        url: e.url,
        author: e.author,
        timestamp: e.sourceTimestamp,
        relevanceScore: e.relevanceScore,
        freshnessScore: e.freshnessScore,
        injectionFlagged: e.injectionFlagged,
      })),
      memoriesUsed: memoriesUsed.map((m) => ({
        id: String(m._id),
        type: m.type,
        content: m.content,
        importance: m.importance,
        pinned: m.pinned,
      })),
      memoriesWritten: memoriesWritten.map((m) => ({
        id: String(m._id),
        type: m.type,
        content: m.content,
        importance: m.importance,
        historyCount: m.history?.length ?? 0,
      })),
    });
  } catch (err) {
    next(err);
  }
});
