import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { getEnv } from '../config/env.ts';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

export interface EncryptedPayload {
  ciphertext: string; // base64
  iv: string; // base64
  authTag: string; // base64
  keyVersion: string;
}

function normalizeKey(hexOrUtf8: string): Buffer {
  const trimmed = hexOrUtf8.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

export function encryptSecret(
  plaintext: string,
  overrideKey?: string,
  keyVersion = 'v1',
): EncryptedPayload {
  const key = normalizeKey(overrideKey ?? getEnv().resolvedTokenEncryptionKey);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });

  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    keyVersion,
  };
}

function decryptWithKey(payload: EncryptedPayload, rawKey: string): string {
  const key = normalizeKey(rawKey);
  const iv = Buffer.from(payload.iv, 'base64');
  const authTag = Buffer.from(payload.authTag, 'base64');
  const ciphertext = Buffer.from(payload.ciphertext, 'base64');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function decryptSecret(
  payload: EncryptedPayload,
  keys?: { primary?: string; previous?: string },
): string {
  const primaryKey = keys?.primary ?? getEnv().resolvedTokenEncryptionKey;
  const previousKey = keys?.previous ?? (keys?.primary ? undefined : getEnv().TOKEN_ENCRYPTION_KEY_PREVIOUS);

  try {
    return decryptWithKey(payload, primaryKey);
  } catch (primaryErr) {
    if (previousKey && previousKey.trim().length > 0) {
      return decryptWithKey(payload, previousKey);
    }
    throw primaryErr;
  }
}

export function reencryptSecret(
  payload: EncryptedPayload,
  oldKey: string,
  newKey: string,
  newKeyVersion = 'v2',
): EncryptedPayload {
  const plaintext = decryptWithKey(payload, oldKey);
  return encryptSecret(plaintext, newKey, newKeyVersion);
}

// ============================================================================
// Short-lived Signed Service Tokens for API <-> MCP Server isolation
// ============================================================================
export interface McpServiceTokenPayload {
  sub: string; // userId
  provider: 'gmail' | 'notion' | 'jira';
  scope: 'mcp:read';
  jti: string;
}

export function signMcpServiceToken(
  userId: string,
  provider: 'gmail' | 'notion' | 'jira',
  secret?: string,
): string {
  const signingKey = secret ?? getEnv().resolvedMcpServiceSecret;
  const payload: McpServiceTokenPayload = {
    sub: userId,
    provider,
    scope: 'mcp:read',
    jti: crypto.randomUUID(),
  };
  return jwt.sign(payload, signingKey, {
    algorithm: 'HS256',
    expiresIn: '90s',
    issuer: 'nexus-mcp-api',
    audience: `nexus-mcp-${provider}`,
  });
}

export function verifyMcpServiceToken(
  token: string,
  expectedProvider: 'gmail' | 'notion' | 'jira',
  secret?: string,
): McpServiceTokenPayload {
  const signingKey = secret ?? getEnv().resolvedMcpServiceSecret;
  const decoded = jwt.verify(token, signingKey, {
    algorithms: ['HS256'],
    issuer: 'nexus-mcp-api',
    audience: `nexus-mcp-${expectedProvider}`,
  }) as McpServiceTokenPayload;

  if (!decoded.sub || decoded.scope !== 'mcp:read') {
    throw new Error('Invalid MCP service token claims');
  }
  return decoded;
}
