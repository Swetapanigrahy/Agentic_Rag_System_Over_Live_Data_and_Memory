import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { getEnv } from '../config/env.ts';
import {
  AuditLogModel,
  ConnectorModel,
  EvalCaseModel,
  EvalResultModel,
  EvidenceModel,
  IndexedItemModel,
  MemoryModel,
  MessageModel,
  RunModel,
  RunStepModel,
  SessionModel,
  ToolCallModel,
  UserModel,
} from '../db/models.ts';
import { ACCESS_COOKIE_NAME, getAuthCookieOptions, REFRESH_COOKIE_NAME, requireAuth } from '../middleware/auth.ts';
import { recordAuditLog } from '../middleware/security.ts';

export const settingsRouter = Router();

settingsRouter.get('/settings', requireAuth, async (req, res, next) => {
  try {
    const env = getEnv();
    const user = await UserModel.findById(req.user!.id).lean();
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    const userObjectId = new Types.ObjectId(req.user!.id);
    const startOfDay = new Date();
    startOfDay.setUTCHours(0, 0, 0, 0);

    const [allTimeAgg, todayAgg] = await Promise.all([
      RunModel.aggregate<{
        runs: number;
        totalTokens: number;
        totalCostUsd: number;
      }>([
        { $match: { userId: userObjectId } },
        {
          $group: {
            _id: null,
            runs: { $sum: 1 },
            totalTokens: { $sum: '$totalTokens' },
            totalCostUsd: { $sum: '$totalCostUsd' },
          },
        },
      ]),
      RunModel.aggregate<{
        runs: number;
        totalTokens: number;
        totalCostUsd: number;
      }>([
        { $match: { userId: userObjectId, createdAt: { $gte: startOfDay } } },
        {
          $group: {
            _id: null,
            runs: { $sum: 1 },
            totalTokens: { $sum: '$totalTokens' },
            totalCostUsd: { $sum: '$totalCostUsd' },
          },
        },
      ]),
    ]);

    // Never return raw API keys — only read-only provider/model metadata
    res.json({
      profile: {
        name: user.name,
        email: user.email,
        timezone: user.timezone,
        piiRedactionEnabled: user.piiRedactionEnabled,
        onboardingCompleted: user.onboardingCompleted,
      },
      aiConfig: {
        provider: env.LLM_PROVIDER,
        modelFast: env.LLM_MODEL_FAST,
        modelSmart: env.LLM_MODEL_SMART,
        embeddingModel: env.EMBEDDING_MODEL,
        fallbackProvider: env.LLM_FALLBACK_PROVIDER || null,
        langsmithEnabled: Boolean(env.LANGSMITH_TRACING && env.LANGSMITH_API_KEY),
        langsmithProject: env.LANGSMITH_PROJECT,
        maxTokensPerRun: env.MAX_TOKENS_PER_RUN,
        maxCostPerRunUsd: env.MAX_COST_PER_RUN_USD,
        dailyCostLimitUsd: env.DAILY_COST_LIMIT_PER_USER_USD,
      },
      usage: {
        allTimeRuns: allTimeAgg[0]?.runs ?? 0,
        allTimeTokens: allTimeAgg[0]?.totalTokens ?? 0,
        allTimeCostUsd: Number((allTimeAgg[0]?.totalCostUsd ?? 0).toFixed(6)),
        todayRuns: todayAgg[0]?.runs ?? 0,
        todayTokens: todayAgg[0]?.totalTokens ?? 0,
        todayCostUsd: Number((todayAgg[0]?.totalCostUsd ?? 0).toFixed(6)),
      },
    });
  } catch (err) {
    next(err);
  }
});

settingsRouter.patch('/settings', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      name: z.string().trim().min(2).max(80).optional(),
      timezone: z.string().trim().min(2).max(64).optional(),
      piiRedactionEnabled: z.boolean().optional(),
      onboardingCompleted: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid settings payload' });
      return;
    }

    const updated = await UserModel.findByIdAndUpdate(
      req.user!.id,
      { $set: parsed.data },
      { new: true },
    ).lean();

    if (!updated) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    await recordAuditLog({ userId: req.user!.id, action: 'settings.update', req });
    res.json({
      ok: true,
      profile: {
        name: updated.name,
        email: updated.email,
        timezone: updated.timezone,
        piiRedactionEnabled: updated.piiRedactionEnabled,
        onboardingCompleted: updated.onboardingCompleted,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Full user data export (GDPR-style, strictly excluding encrypted tokens & password hashes)
settingsRouter.get('/account/export', requireAuth, async (req, res, next) => {
  try {
    const userId = req.user!.id;
    const [user, sessions, messages, runs, memories, connectors, evalCases, evalResults] =
      await Promise.all([
        UserModel.findById(userId).select('-passwordHash -refreshTokens -resetPasswordTokenHash').lean(),
        SessionModel.find({ userId }).lean(),
        MessageModel.find({ userId }).lean(),
        RunModel.find({ userId }).lean(),
        MemoryModel.find({ userId }).select('-embedding').lean(),
        ConnectorModel.find({ userId })
          .select('-encryptedAccessToken -encryptedRefreshToken')
          .lean(),
        EvalCaseModel.find({ userId }).lean(),
        EvalResultModel.find({ userId }).lean(),
      ]);

    await recordAuditLog({ userId, action: 'account.export', req });

    res.setHeader('Content-Disposition', 'attachment; filename="nexus-mcp-export.json"');
    res.json({
      exportedAt: new Date().toISOString(),
      user,
      sessions,
      messages,
      runs,
      memories,
      connectors,
      evalCases,
      evalResults,
    });
  } catch (err) {
    next(err);
  }
});

// Complete permanent account & data deletion
settingsRouter.delete('/account', requireAuth, async (req, res, next) => {
  try {
    const userId = req.user!.id;
    await Promise.all([
      SessionModel.deleteMany({ userId }),
      MessageModel.deleteMany({ userId }),
      RunModel.deleteMany({ userId }),
      RunStepModel.deleteMany({ userId }),
      ToolCallModel.deleteMany({ userId }),
      EvidenceModel.deleteMany({ userId }),
      MemoryModel.deleteMany({ userId }),
      ConnectorModel.deleteMany({ userId }),
      IndexedItemModel.deleteMany({ userId }),
      EvalCaseModel.deleteMany({ userId }),
      EvalResultModel.deleteMany({ userId }),
      AuditLogModel.deleteMany({ userId }),
      UserModel.deleteOne({ _id: userId }),
    ]);

    res.clearCookie(ACCESS_COOKIE_NAME, getAuthCookieOptions(0));
    res.clearCookie(REFRESH_COOKIE_NAME, getAuthCookieOptions(0));
    res.json({ ok: true, message: 'Account and all associated data permanently deleted.' });
  } catch (err) {
    next(err);
  }
});
