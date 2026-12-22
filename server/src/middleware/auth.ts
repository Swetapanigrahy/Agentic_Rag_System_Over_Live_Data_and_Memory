import type { NextFunction, Request, Response } from 'express';
import { verifyAccessToken } from '../security/jwt.ts';

export const ACCESS_COOKIE_NAME = 'nexus_access_token';
export const REFRESH_COOKIE_NAME = 'nexus_refresh_token';

export function getAuthCookieOptions(maxAgeMs: number, req?: Request) {
  const isTest = process.env.NODE_ENV === 'test';
  const isHttpsReq = req
    ? req.secure || req.headers['x-forwarded-proto'] === 'https'
    : process.env.NODE_ENV === 'production' ||
      Boolean(process.env.APP_URL && process.env.APP_URL.startsWith('https://'));

  const secure = !isTest && isHttpsReq;

  return {
    httpOnly: true,
    secure,
    sameSite: (secure ? 'none' : 'lax') as 'none' | 'lax',
    path: '/',
    maxAge: maxAgeMs,
  };
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  try {
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
    const cookieToken = req.cookies?.[ACCESS_COOKIE_NAME] as string | undefined;
    const token = bearerToken || cookieToken;

    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    const claims = verifyAccessToken(token);
    req.user = {
      id: claims.sub,
      email: claims.email,
      name: claims.name,
    };
    next();
  } catch {
    res.status(401).json({ error: 'Session expired or invalid token' });
  }
}
