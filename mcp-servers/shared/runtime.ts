import { ConnectorModel } from '../../server/src/db/models.ts';
import { decryptSecret, encryptSecret } from '../../server/src/security/encryption.ts';
import { getEnv } from '../../server/src/config/env.ts';
import type { ConnectorProvider } from '../../shared/schemas.ts';

// Per-user sliding window rate limiter inside MCP servers (30 calls / minute / provider)
const rateWindows = new Map<string, number[]>();
const MAX_CALLS_PER_MINUTE = 30;

export function enforceMcpRateLimit(userId: string, provider: ConnectorProvider): void {
  const key = `${userId}:${provider}`;
  const now = Date.now();
  const windowStart = now - 60_000;
  const timestamps = (rateWindows.get(key) ?? []).filter((t) => t > windowStart);
  if (timestamps.length >= MAX_CALLS_PER_MINUTE) {
    throw new Error(`Rate limit exceeded for ${provider} MCP connector (max ${MAX_CALLS_PER_MINUTE}/min)`);
  }
  timestamps.push(now);
  rateWindows.set(key, timestamps);
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  options: { timeoutMs?: number; maxRetries?: number } = {},
): Promise<Response> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  const maxRetries = options.maxRetries ?? 2;

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      clearTimeout(timer);

      if (response.status === 429 || response.status >= 500) {
        if (attempt < maxRetries) {
          const retryAfter = Number(response.headers.get('retry-after') ?? 0);
          const backoffMs =
            retryAfter > 0
              ? Math.min(retryAfter * 1000, 5000)
              : Math.min(400 * 2 ** attempt + Math.random() * 200, 4000);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
      }
      return response;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Upstream request failed');
}

export interface DecryptedConnectorCredentials {
  accessToken: string;
  cloudId?: string;
  siteUrl?: string;
  accountEmail?: string;
  workspaceName?: string;
}

export async function loadAndRefreshConnectorToken(
  userId: string,
  provider: ConnectorProvider,
): Promise<DecryptedConnectorCredentials> {
  const connector = await ConnectorModel.findOne({ userId, provider });
  if (!connector || connector.status !== 'connected' || !connector.encryptedAccessToken) {
    throw new Error(
      `Connector "${provider}" is not connected for this user. Connect ${provider} in /connectors to query live data.`,
    );
  }

  let accessToken = decryptSecret(connector.encryptedAccessToken);
  const expiresSoon =
    connector.tokenExpiresAt && connector.tokenExpiresAt.getTime() < Date.now() + 120_000;

  if (expiresSoon && connector.encryptedRefreshToken) {
    const refreshToken = decryptSecret(connector.encryptedRefreshToken);
    const refreshed = await refreshOAuthToken(provider, refreshToken);
    if (!refreshed) {
      connector.status = 'reconnect_needed';
      connector.lastError = 'OAuth refresh token rejected or revoked. Please reconnect.';
      await connector.save();
      throw new Error(`Connector "${provider}" token expired and requires reconnection.`);
    }

    accessToken = refreshed.accessToken;
    connector.encryptedAccessToken = encryptSecret(refreshed.accessToken);
    if (refreshed.refreshToken) {
      connector.encryptedRefreshToken = encryptSecret(refreshed.refreshToken);
    }
    if (refreshed.expiresInSeconds) {
      connector.tokenExpiresAt = new Date(Date.now() + refreshed.expiresInSeconds * 1000);
    }
    connector.lastError = undefined;
    await connector.save();
  }

  return {
    accessToken,
    cloudId: connector.cloudId,
    siteUrl: connector.siteUrl,
    accountEmail: connector.accountEmail,
    workspaceName: connector.workspaceName,
  };
}

async function refreshOAuthToken(
  provider: ConnectorProvider,
  refreshToken: string,
): Promise<{ accessToken: string; refreshToken?: string; expiresInSeconds?: number } | null> {
  const env = getEnv();

  if (provider === 'gmail') {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return null;
    const res = await fetchWithRetry('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) return null;
    return { accessToken: data.access_token, expiresInSeconds: data.expires_in };
  }

  if (provider === 'jira') {
    if (!env.ATLASSIAN_CLIENT_ID || !env.ATLASSIAN_CLIENT_SECRET) return null;
    const res = await fetchWithRetry('https://auth.atlassian.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        client_id: env.ATLASSIAN_CLIENT_ID,
        client_secret: env.ATLASSIAN_CLIENT_SECRET,
        refresh_token: refreshToken,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!data.access_token) return null;
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresInSeconds: data.expires_in,
    };
  }

  // Notion access tokens do not expire by default unless revoked
  return null;
}
