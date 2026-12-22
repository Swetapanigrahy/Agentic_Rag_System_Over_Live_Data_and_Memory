import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getEnv } from '../config/env.ts';

const BCRYPT_ROUNDS = 12;

export interface AccessTokenClaims {
  sub: string;
  email: string;
  name: string;
  type: 'access';
}

export interface RefreshTokenClaims {
  sub: string;
  family: string;
  jti: string;
  type: 'refresh';
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function signAccessToken(user: { id: string; email: string; name: string }): string {
  const env = getEnv();
  const payload: AccessTokenClaims = {
    sub: user.id,
    email: user.email,
    name: user.name,
    type: 'access',
  };
  return jwt.sign(payload, env.resolvedJwtAccessSecret, {
    algorithm: 'HS256',
    expiresIn: '15m',
    issuer: 'nexus-mcp',
  });
}

export function verifyAccessToken(token: string): AccessTokenClaims {
  const env = getEnv();
  const decoded = jwt.verify(token, env.resolvedJwtAccessSecret, {
    algorithms: ['HS256'],
    issuer: 'nexus-mcp',
  }) as AccessTokenClaims;
  if (decoded.type !== 'access' || !decoded.sub) {
    throw new Error('Invalid access token');
  }
  return decoded;
}

export function signRefreshToken(
  userId: string,
  family: string = crypto.randomUUID(),
): { token: string; tokenHash: string; jti: string; family: string; expiresAt: Date } {
  const env = getEnv();
  const jti = crypto.randomUUID();
  const payload: RefreshTokenClaims = {
    sub: userId,
    family,
    jti,
    type: 'refresh',
  };
  const token = jwt.sign(payload, env.resolvedJwtRefreshSecret, {
    algorithm: 'HS256',
    expiresIn: '7d',
    issuer: 'nexus-mcp',
  });
  return {
    token,
    tokenHash: hashToken(token),
    jti,
    family,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  };
}

export function verifyRefreshToken(token: string): RefreshTokenClaims {
  const env = getEnv();
  const decoded = jwt.verify(token, env.resolvedJwtRefreshSecret, {
    algorithms: ['HS256'],
    issuer: 'nexus-mcp',
  }) as RefreshTokenClaims;
  if (decoded.type !== 'refresh' || !decoded.sub || !decoded.jti) {
    throw new Error('Invalid refresh token');
  }
  return decoded;
}

export function generateCsrfToken(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function generateResetToken(): { rawToken: string; tokenHash: string; expiresAt: Date } {
  const rawToken = crypto.randomBytes(32).toString('hex');
  return {
    rawToken,
    tokenHash: hashToken(rawToken),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000), // 1 hour
  };
}
