import { Router } from 'express';
import { EvalCaseCreateSchema } from '../../../shared/schemas.ts';
import { EvalCaseModel, EvalResultModel } from '../db/models.ts';
import { requireAuth } from '../middleware/auth.ts';
import { executeEvalSuite, generateGoldenCasesFromWorkspace } from '../evals/evalService.ts';

export const evalsRouter = Router();

evalsRouter.get('/cases', requireAuth, async (req, res, next) => {
  try {
    const cases = await EvalCaseModel.find({ userId: req.user!.id })
      .sort({ createdAt: -1 })
      .lean();
    res.json({
      cases: cases.map((c) => ({
        id: String(c._id),
        question: c.question,
        expectedFacts: c.expectedFacts,
        expectedSources: c.expectedSources,
        tags: c.tags,
        generatedFromWorkspace: c.generatedFromWorkspace,
        createdAt: c.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

evalsRouter.post('/cases', requireAuth, async (req, res, next) => {
  try {
    const parsed = EvalCaseCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid eval case' });
      return;
    }
    const created = await EvalCaseModel.create({
      userId: req.user!.id,
      ...parsed.data,
      generatedFromWorkspace: false,
    });
    res.status(201).json({
      evalCase: {
        id: String(created._id),
        question: created.question,
        expectedFacts: created.expectedFacts,
        expectedSources: created.expectedSources,
        tags: created.tags,
        generatedFromWorkspace: created.generatedFromWorkspace,
        createdAt: created.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

evalsRouter.patch('/cases/:id', requireAuth, async (req, res, next) => {
  try {
    const parsed = EvalCaseCreateSchema.partial().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid update' });
      return;
    }
    const updated = await EvalCaseModel.findOneAndUpdate(
      { _id: req.params.id, userId: req.user!.id },
      { $set: parsed.data },
      { new: true },
    );
    if (!updated) {
      res.status(404).json({ error: 'Eval case not found' });
      return;
    }
    res.json({ evalCase: updated });
  } catch (err) {
    next(err);
  }
});

evalsRouter.delete('/cases/:id', requireAuth, async (req, res, next) => {
  try {
    const deleted = await EvalCaseModel.findOneAndDelete({
      _id: req.params.id,
      userId: req.user!.id,
    });
    if (!deleted) {
      res.status(404).json({ error: 'Eval case not found' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

evalsRouter.post('/generate-from-workspace', requireAuth, async (req, res, next) => {
  try {
    const created = await generateGoldenCasesFromWorkspace(req.user!.id);
    res.status(201).json({
      count: created.length,
      cases: created.map((c) => ({
        id: String(c._id),
        question: c.question,
        expectedFacts: c.expectedFacts,
        expectedSources: c.expectedSources,
        tags: c.tags,
        generatedFromWorkspace: c.generatedFromWorkspace,
        createdAt: c.createdAt,
      })),
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Generation failed' });
  }
});

evalsRouter.post('/run', requireAuth, async (req, res, next) => {
  try {
    const suiteName =
      typeof req.body?.suiteName === 'string' && req.body.suiteName.trim().length > 0
        ? req.body.suiteName.trim()
        : 'Workspace Golden Set';
    const result = await executeEvalSuite(req.user!.id, suiteName);
    res.status(201).json({
      result: {
        id: String(result._id),
        suiteName: result.suiteName,
        totalCases: result.totalCases,
        passedCases: result.passedCases,
        avgCitationAccuracy: result.avgCitationAccuracy,
        avgGroundedness: result.avgGroundedness,
        avgToolEfficiency: result.avgToolEfficiency,
        latencyP50Ms: result.latencyP50Ms,
        latencyP95Ms: result.latencyP95Ms,
        avgCostUsd: result.avgCostUsd,
        outcomes: result.outcomes,
        createdAt: result.createdAt,
      },
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Eval run failed' });
  }
});

evalsRouter.get('/results', requireAuth, async (req, res, next) => {
  try {
    const results = await EvalResultModel.find({ userId: req.user!.id })
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();
    res.json({
      results: results.map((r) => ({
        id: String(r._id),
        suiteName: r.suiteName,
        totalCases: r.totalCases,
        passedCases: r.passedCases,
        avgCitationAccuracy: r.avgCitationAccuracy,
        avgGroundedness: r.avgGroundedness,
        avgToolEfficiency: r.avgToolEfficiency,
        latencyP50Ms: r.latencyP50Ms,
        latencyP95Ms: r.latencyP95Ms,
        avgCostUsd: r.avgCostUsd,
        outcomes: r.outcomes,
        createdAt: r.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});
