import { Router } from 'express';
import { z } from 'zod';
import { MemoryTypeSchema, MemoryUpdateSchema } from '../../../shared/schemas.ts';
import { MemoryModel } from '../db/models.ts';
import { requireAuth } from '../middleware/auth.ts';
import { computeTimeDecay, retrieveRelevantMemories } from '../memory/memoryService.ts';
import { getActiveAIRuntime } from '../ai/registry.ts';
import { hashEmbeddingText, sharedEmbeddingService } from '../ai/embeddings.ts';

export const memoriesRouter = Router();

memoriesRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const typeFilter =
      typeof req.query.type === 'string' && MemoryTypeSchema.safeParse(req.query.type).success
        ? req.query.type
        : undefined;

    const filter: Record<string, unknown> = { userId: req.user!.id };
    if (typeFilter) filter.type = typeFilter;

    const docs = await MemoryModel.find(filter)
      .select('-embedding')
      .sort({ pinned: -1, importance: -1, lastUsedAt: -1 })
      .limit(200)
      .lean();

    const now = new Date();
    res.json({
      memories: docs.map((m) => ({
        id: String(m._id),
        type: m.type,
        content: m.content,
        entities: m.entities ?? [],
        importance: m.importance,
        pinned: m.pinned,
        decay: computeTimeDecay(new Date(m.lastUsedAt ?? m.createdAt), m.pinned, now),
        history: m.history ?? [],
        sourceRunId: m.sourceRunId ? String(m.sourceRunId) : undefined,
        sourceSessionId: m.sourceSessionId ? String(m.sourceSessionId) : undefined,
        createdAt: m.createdAt,
        lastUsedAt: m.lastUsedAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

memoriesRouter.post('/search', requireAuth, async (req, res, next) => {
  try {
    const schema = z.object({
      query: z.string().trim().min(1),
      type: MemoryTypeSchema.optional(),
      limit: z.number().int().min(1).max(30).default(10),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Search query is required' });
      return;
    }

    const aiRuntime = getActiveAIRuntime();
    const results = await retrieveRelevantMemories({
      userId: req.user!.id,
      query: parsed.data.query,
      aiRuntime,
      limit: parsed.data.limit,
      typeFilter: parsed.data.type,
    });

    res.json({ results });
  } catch (err) {
    next(err);
  }
});

// Memory diff for a specific session (what was created or updated during that session)
memoriesRouter.get('/diff/:sessionId', requireAuth, async (req, res, next) => {
  try {
    const docs = await MemoryModel.find({
      userId: req.user!.id,
      sourceSessionId: req.params.sessionId,
    })
      .select('-embedding')
      .sort({ updatedAt: -1 })
      .lean();

    res.json({
      sessionId: req.params.sessionId,
      changes: docs.map((m) => ({
        id: String(m._id),
        type: m.type,
        content: m.content,
        changeType: (m.history?.length ?? 0) > 0 ? 'merged' : 'created',
        previousContent: m.history?.length ? m.history[m.history.length - 1]?.previousContent : undefined,
        importance: m.importance,
        updatedAt: m.updatedAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

memoriesRouter.patch('/:id', requireAuth, async (req, res, next) => {
  try {
    const parsed = MemoryUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid memory update' });
      return;
    }

    const doc = await MemoryModel.findOne({ _id: req.params.id, userId: req.user!.id });
    if (!doc) {
      res.status(404).json({ error: 'Memory not found' });
      return;
    }

    if (parsed.data.content !== undefined && parsed.data.content !== doc.content) {
      doc.history.push({
        previousContent: doc.content,
        replacedAt: new Date(),
        reason: 'Manual edit by user',
      });
      doc.content = parsed.data.content;
      try {
        const aiRuntime = getActiveAIRuntime();
        const [emb] = await sharedEmbeddingService.embedBatch(
          aiRuntime.embeddingProvider,
          aiRuntime.embeddingModel,
          [parsed.data.content],
        );
        if (emb) {
          doc.embedding = emb.vector;
          doc.embeddingModel = emb.model;
          doc.embeddingDimension = emb.dimension;
          doc.contentHash = emb.contentHash;
        }
      } catch {
        doc.contentHash = hashEmbeddingText(parsed.data.content, doc.embeddingModel);
      }
    }

    if (parsed.data.type !== undefined) doc.type = parsed.data.type;
    if (parsed.data.importance !== undefined) doc.importance = parsed.data.importance;
    if (parsed.data.pinned !== undefined) {
      doc.pinned = parsed.data.pinned;
      if (doc.pinned) doc.decay = 1.0;
    }
    if (parsed.data.entities !== undefined) doc.entities = parsed.data.entities;

    await doc.save();

    res.json({
      memory: {
        id: String(doc._id),
        type: doc.type,
        content: doc.content,
        entities: doc.entities,
        importance: doc.importance,
        pinned: doc.pinned,
        decay: doc.decay,
        history: doc.history,
        createdAt: doc.createdAt,
        lastUsedAt: doc.lastUsedAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

memoriesRouter.delete('/:id', requireAuth, async (req, res, next) => {
  try {
    const deleted = await MemoryModel.findOneAndDelete({
      _id: req.params.id,
      userId: req.user!.id,
    });
    if (!deleted) {
      res.status(404).json({ error: 'Memory not found' });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
