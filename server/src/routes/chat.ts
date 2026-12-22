import { Router } from 'express';
import {
  ChatStreamInputSchema,
  MessageFeedbackSchema,
  type SSEEvent,
} from '../../../shared/schemas.ts';
import { MessageModel, SessionModel } from '../db/models.ts';
import { requireAuth } from '../middleware/auth.ts';
import { runNexusAgent } from '../agent/graph.ts';

export const chatRouter = Router();

// ============================================================================
// Sessions CRUD
// ============================================================================
chatRouter.get('/sessions', requireAuth, async (req, res, next) => {
  try {
    const sessions = await SessionModel.find({ userId: req.user!.id })
      .sort({ lastActiveAt: -1 })
      .limit(50)
      .lean();
    res.json({
      sessions: sessions.map((s) => ({
        id: String(s._id),
        title: s.title,
        rollingSummary: s.rollingSummary,
        lastActiveAt: s.lastActiveAt,
        createdAt: s.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

chatRouter.post('/sessions', requireAuth, async (req, res, next) => {
  try {
    const title =
      typeof req.body?.title === 'string' && req.body.title.trim().length > 0
        ? req.body.title.trim().slice(0, 120)
        : 'New Investigation';

    const session = await SessionModel.create({
      userId: req.user!.id,
      title,
      rollingSummary: '',
      lastActiveAt: new Date(),
    });
    res.status(201).json({
      session: {
        id: String(session._id),
        title: session.title,
        rollingSummary: session.rollingSummary,
        lastActiveAt: session.lastActiveAt,
        createdAt: session.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

chatRouter.get('/sessions/:id', requireAuth, async (req, res, next) => {
  try {
    const session = await SessionModel.findOne({
      _id: req.params.id,
      userId: req.user!.id,
    }).lean();

    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    const messages = await MessageModel.find({
      sessionId: session._id,
      userId: req.user!.id,
    })
      .sort({ createdAt: 1 })
      .lean();

    res.json({
      session: {
        id: String(session._id),
        title: session.title,
        rollingSummary: session.rollingSummary,
        lastActiveAt: session.lastActiveAt,
      },
      messages: messages.map((m) => ({
        id: String(m._id),
        role: m.role,
        content: m.content,
        runId: m.runId ? String(m.runId) : undefined,
        feedback: m.feedback,
        citations: m.citations ?? [],
        createdAt: m.createdAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

chatRouter.delete('/sessions/:id', requireAuth, async (req, res, next) => {
  try {
    const deleted = await SessionModel.findOneAndDelete({
      _id: req.params.id,
      userId: req.user!.id,
    });
    if (!deleted) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
    await MessageModel.deleteMany({ sessionId: deleted._id, userId: req.user!.id });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

chatRouter.patch('/messages/:id/feedback', requireAuth, async (req, res, next) => {
  try {
    const parsed = MessageFeedbackSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid feedback value' });
      return;
    }
    const updated = await MessageModel.findOneAndUpdate(
      { _id: req.params.id, userId: req.user!.id },
      { $set: { feedback: parsed.data.feedback } },
      { new: true },
    );
    if (!updated) {
      res.status(404).json({ error: 'Message not found' });
      return;
    }
    res.json({ ok: true, feedback: updated.feedback });
  } catch (err) {
    next(err);
  }
});

// ============================================================================
// Streaming Agent Chat Endpoint (SSE + Real AbortController)
// ============================================================================
chatRouter.post('/chat/stream', requireAuth, async (req, res) => {
  const parsed = ChatStreamInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid chat payload' });
    return;
  }

  let sessionId = parsed.data.sessionId;
  if (sessionId) {
    const owned = await SessionModel.findOne({ _id: sessionId, userId: req.user!.id });
    if (!owned) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }
  } else {
    const created = await SessionModel.create({
      userId: req.user!.id,
      title: parsed.data.question.slice(0, 60),
      lastActiveAt: new Date(),
    });
    sessionId = String(created._id);
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  const emit = (event: SSEEvent) => {
    if (res.writableEnded) return;
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  };

  try {
    await runNexusAgent({
      userId: req.user!.id,
      sessionId,
      question: parsed.data.question,
      timezone: parsed.data.timezone,
      signal: abortController.signal,
      emit,
    });
  } catch (err) {
    if (!res.writableEnded) {
      const msg = err instanceof Error ? err.message : 'Stream execution error';
      emit({ type: 'error', code: 'STREAM_ERROR', message: msg });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});
