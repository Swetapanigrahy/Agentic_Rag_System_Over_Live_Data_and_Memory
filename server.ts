import 'dotenv/config';
import path from 'node:path';
import express from 'express';
import { getEnv, validateEnvironment } from './server/src/config/env.ts';
import { logger } from './server/src/config/logger.ts';
import { connectDatabase, disconnectDatabase } from './server/src/db/connect.ts';
import {
  initializeBackgroundQueues,
  shutdownBackgroundQueues,
} from './server/src/jobs/queue.ts';
import { createExpressApp } from './server/src/app.ts';

async function bootstrap() {
  // Validate env at startup (fails fast when STRICT_ENV_VALIDATION=true)
  const env = validateEnvironment(process.env);
  if (env.missingCritical.length > 0) {
    logger.warn(
      { missing: env.missingCritical.map((m) => m.key) },
      'NEXUS-MCP started with missing credentials — check /api/ready setup checklist',
    );
  }

  const app = createExpressApp();
  const port = Number(process.env.PORT || getEnv().PORT || 3000);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve('dist');
    app.use(express.static(distPath));
    app.get(/.*/, (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Bind port immediately so Cloud Run / container health probes succeed without waiting on DB/binary init
  const server = app.listen(port, '0.0.0.0', () => {
    logger.info(
      {
        port,
        env: env.NODE_ENV,
        llmProvider: env.LLM_PROVIDER,
        modelFast: env.LLM_MODEL_FAST,
        modelSmart: env.LLM_MODEL_SMART,
      },
      `NEXUS-MCP server listening on http://0.0.0.0:${port}`,
    );
  });

  // Connect MongoDB & optional BullMQ workers right after binding the port
  void connectDatabase()
    .then(() => initializeBackgroundQueues())
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (env.STRICT_ENV_VALIDATION) {
        logger.error({ reason: msg }, 'Fatal database initialization error');
        process.exit(1);
      } else {
        logger.warn({ reason: msg }, 'Database initialization deferred — check /api/ready for details');
      }
    });

  const gracefulShutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down NEXUS-MCP gracefully');
    server.close();
    await shutdownBackgroundQueues();
    await disconnectDatabase();
    process.exit(0);
  };

  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
