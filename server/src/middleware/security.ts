import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { AuditLogModel } from '../db/models.ts';
import { logger } from '../config/logger.ts';
import { sanitizeMongoInput } from '../security/promptGuard.ts';
import { getEnv } from '../config/env.ts';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      user?: {
        id: string;
        email: string;
        name: string;
      };
    }
  }
}

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header('x-request-id');
  const requestId = incoming && incoming.length <= 64 ? incoming : crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}

export function nosqlSanitizeMiddleware(req: Request, _res: Response, next: NextFunction): void {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeMongoInput(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    req.query = sanitizeMongoInput(req.query);
  }
  if (req.params && typeof req.params === 'object') {
    req.params = sanitizeMongoInput(req.params);
  }
  next();
}

export function originCsrfMiddleware(req: Request, res: Response, next: NextFunction): void {
  // Safe methods are exempt from CSRF mutation check
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    next();
    return;
  }

  // If using explicit Authorization: Bearer header (not cookie-only), CSRF is mitigated
  if (req.headers.authorization?.startsWith('Bearer ')) {
    next();
    return;
  }

  // In test mode (supertest without Origin header), allow if no browser origin is present
  if (process.env.NODE_ENV === 'test' && !req.headers.origin) {
    next();
    return;
  }

  const origin = req.headers.origin;
  const requestedWith = req.headers['x-requested-with'];
  if (!origin) {
    // Allow same-origin requests carrying our custom X-Requested-With header
    if (requestedWith === 'NEXUS-MCP') {
      next();
      return;
    }
    res.status(403).json({ error: 'Missing Origin header for state-changing request' });
    return;
  }

  const env = getEnv();
  const allowedOrigins = new Set<string>();
  try {
    allowedOrigins.add(new URL(env.resolvedAppUrl).origin);
  } catch {
    // ignore malformed URL
  }
  try {
    allowedOrigins.add(new URL(env.CLIENT_URL).origin);
  } catch {
    // ignore
  }
  const forwardedHost = req.headers['x-forwarded-host'] ?? req.headers.host;
  if (typeof forwardedHost === 'string' && forwardedHost.length > 0) {
    allowedOrigins.add(`https://${forwardedHost}`);
    allowedOrigins.add(`http://${forwardedHost}`);
  }

  if (allowedOrigins.has(origin)) {
    next();
    return;
  }

  res.status(403).json({ error: 'Forbidden request origin' });
}

export async function recordAuditLog(params: {
  userId?: string;
  action: string;
  resource?: string;
  req?: Request;
  status?: 'success' | 'failure';
  details?: Record<string, unknown>;
}): Promise<void> {
  try {
    await AuditLogModel.create({
      userId: params.userId,
      action: params.action,
      resource: params.resource,
      ipAddress: params.req?.ip,
      userAgent: params.req?.headers['user-agent'],
      status: params.status ?? 'success',
      details: params.details,
    });
  } catch (err) {
    logger.warn({ err, action: params.action }, 'Failed to write audit log');
  }
}

export function globalErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const status =
    typeof err === 'object' && err !== null && 'statusCode' in err && typeof (err as { statusCode: unknown }).statusCode === 'number'
      ? (err as { statusCode: number }).statusCode
      : 500;
  const message =
    err instanceof Error ? err.message : 'An unexpected server error occurred';

  logger.error(
    {
      requestId: req.requestId,
      method: req.method,
      path: req.path,
      status,
      err: err instanceof Error ? { name: err.name, message: err.message } : err,
    },
    'Unhandled request error',
  );

  if (res.headersSent) {
    return;
  }

  res.status(status).json({
    error: status >= 500 && process.env.NODE_ENV === 'production' ? 'Internal server error' : message,
    requestId: req.requestId,
  });
}
