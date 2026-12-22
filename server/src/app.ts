import express from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { getEnv } from './config/env.ts';
import { openApiSpec } from './config/openapi.ts';
import { getDatabaseStatus, waitForDatabaseReady } from './db/connect.ts';
import { getQueueStatus } from './jobs/queue.ts';
import {
  globalErrorHandler,
  nosqlSanitizeMiddleware,
  originCsrfMiddleware,
  requestIdMiddleware,
} from './middleware/security.ts';
import { authRouter } from './routes/auth.ts';
import { connectorsRouter } from './routes/connectors.ts';
import { chatRouter } from './routes/chat.ts';
import { tracesRouter } from './routes/traces.ts';
import { memoriesRouter } from './routes/memories.ts';
import { evalsRouter } from './routes/evals.ts';
import { settingsRouter } from './routes/settings.ts';

export function createExpressApp() {
  const env = getEnv();
  const app = express();

  app.set('trust proxy', 1);

  // Security headers compatible with embedded preview iframe & Google Fonts
  app.use(
    helmet({
      contentSecurityPolicy: false,
      frameguard: false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  // Strict CORS allow-list (never wildcard with credentials)
  const allowedOrigins = new Set<string>([
    env.CLIENT_URL,
    env.resolvedAppUrl,
    'http://localhost:3000',
    'http://127.0.0.1:3000',
  ]);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );

  app.use(requestIdMiddleware);
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  app.use(nosqlSanitizeMiddleware);

  // Rate limiting for /api routes (disabled in test mode)
  if (process.env.NODE_ENV !== 'test') {
    app.use(
      '/api',
      rateLimit({
        windowMs: 60 * 1000,
        max: 120,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Too many requests. Please slow down and try again shortly.' },
      }),
    );
  }

  // Health, Readiness & OpenAPI endpoints (exempt from CSRF)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'nexus-mcp',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/ready', (_req, res) => {
    const db = getDatabaseStatus();
    const queue = getQueueStatus();
    const currentEnv = getEnv();
    const ready = db.connected && currentEnv.missingCritical.length === 0;
    res.status(ready ? 200 : 503).json({
      ready,
      database: db,
      queue,
      llmProvider: currentEnv.LLM_PROVIDER,
      checklist: currentEnv.checklist,
      missingCritical: currentEnv.missingCritical,
    });
  });

  app.get('/api/docs', (_req, res) => {
    res.json(openApiSpec);
  });

  // CSRF Origin validation on state-changing /api routes
  app.use('/api', originCsrfMiddleware);

  // Ensure MongoDB connection has finished initializing before serving DB-backed routes
  // (Passive bootstrap endpoints /auth/session and /runs/stats/public handle disconnected DB gracefully)
  app.use('/api', async (req, res, next) => {
    if (
      req.method === 'GET' &&
      (req.path === '/auth/session' || req.path === '/runs/stats/public')
    ) {
      next();
      return;
    }

    try {
      await waitForDatabaseReady();
      next();
    } catch (err) {
      res.status(503).json({
        error:
          err instanceof Error
            ? err.message
            : 'Database is still initializing. Please retry shortly.',
      });
    }
  });

  // Domain Routers
  app.use('/api/auth', authRouter);
  app.use('/api/connectors', connectorsRouter);
  app.use('/api', chatRouter);
  app.use('/api/runs', tracesRouter);
  app.use('/api/memories', memoriesRouter);
  app.use('/api/evals', evalsRouter);
  app.use('/api', settingsRouter);

  app.use(globalErrorHandler);

  return app;
}
