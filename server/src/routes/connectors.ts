import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  CONNECTOR_READ_ONLY_SCOPES,
  ConnectorProviderSchema,
  type ConnectorProvider,
} from '../../../shared/schemas.ts';
import { getEnv } from '../config/env.ts';
import { ConnectorModel } from '../db/models.ts';
import { decryptSecret, encryptSecret } from '../security/encryption.ts';
import { requireAuth } from '../middleware/auth.ts';
import { recordAuditLog } from '../middleware/security.ts';
import { checkMcpServerHealth, invokeMcpTool } from '../mcp/client.ts';
import { enqueueConnectorSync } from '../jobs/queue.ts';

export const connectorsRouter = Router();

// ============================================================================
// Bounded Browser-Bound OAuth State + PKCE Store (globalThis anchored)
// ============================================================================
interface PendingOAuthEntry {
  userId: string;
  provider: ConnectorProvider;
  nonceHash: string;
  codeVerifier: string;
  redirectUri: string;
  expiresAt: number;
}

const g = globalThis as typeof globalThis & {
  __nexusOAuthStates?: Map<string, PendingOAuthEntry>;
};
const pendingStates = (g.__nexusOAuthStates ??= new Map());
const OAUTH_STATE_COOKIE = 'nexus_oauth_nonce';

function sha256Hex(val: string): string {
  return crypto.createHash('sha256').update(val, 'utf8').digest('hex');
}

function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

function cleanCred(val?: string): string | undefined {
  if (!val) return undefined;
  let cleaned = val.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned || cleaned.startsWith('MY_')) return undefined;
  return cleaned;
}

function getCallbackUrl(provider: ConnectorProvider, req?: Request): string {
  const env = getEnv();
  if (req) {
    const rawHost = (req.headers['x-forwarded-host'] || req.headers.host || '')
      .toString()
      .split(',')[0]
      .trim();
    if (rawHost && /^[a-z0-9.-]+(:\d+)?$/i.test(rawHost)) {
      const rawProto = (req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http'))
        .toString()
        .split(',')[0]
        .trim();
      const proto = rawProto === 'https' ? 'https' : 'http';
      return `${proto}://${rawHost}/api/connectors/${provider}/oauth/callback`;
    }
  }
  return `${env.resolvedAppUrl}/api/connectors/${provider}/oauth/callback`;
}

function isProviderConfigured(provider: ConnectorProvider): boolean {
  const env = getEnv();
  if (provider === 'gmail') {
    return Boolean(cleanCred(env.GOOGLE_CLIENT_ID) && cleanCred(env.GOOGLE_CLIENT_SECRET));
  }
  if (provider === 'notion') {
    return Boolean(cleanCred(env.NOTION_CLIENT_ID) && cleanCred(env.NOTION_CLIENT_SECRET));
  }
  return Boolean(cleanCred(env.ATLASSIAN_CLIENT_ID) && cleanCred(env.ATLASSIAN_CLIENT_SECRET));
}

function renderOAuthCallbackHtml(
  provider: ConnectorProvider,
  success: boolean,
  errorMessage?: string,
): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider }
    : { type: 'OAUTH_AUTH_ERROR', provider, error: errorMessage || 'OAuth authorization failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>NEXUS-MCP OAuth</title></head>
  <body style="font-family: system-ui, sans-serif; background:#090D16; color:#E2E8F0; padding:24px;">
    <script>
      (function() {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/connectors';
        }
      })();
    </script>
    <p>${success ? 'Connector authorized. Closing window...' : 'Authorization could not be completed. You may close this window.'}</p>
  </body>
</html>`;
}

// List all 3 connectors with real DB state, scopes, and credential readiness
connectorsRouter.get('/', requireAuth, async (req, res, next) => {
  try {
    const existing = await ConnectorModel.find({ userId: req.user!.id })
      .select('-encryptedAccessToken -encryptedRefreshToken')
      .lean();
    const byProvider = new Map(existing.map((c) => [c.provider, c]));
    const providers: ConnectorProvider[] = ['gmail', 'notion', 'jira'];

    const connectors = providers.map((provider) => {
      const doc = byProvider.get(provider);
      const configured = isProviderConfigured(provider);
      const scopeMeta = CONNECTOR_READ_ONLY_SCOPES[provider];

      return {
        provider,
        configured,
        status: doc?.status ?? (!configured ? 'not_configured' : 'disconnected'),
        scopes: doc?.scopes?.length ? doc.scopes : scopeMeta.scopes,
        plainLanguageScopes: scopeMeta.plainLanguage,
        description: scopeMeta.description,
        callbackUrl: getCallbackUrl(provider, req),
        accountEmail: doc?.accountEmail,
        workspaceName: doc?.workspaceName,
        siteUrl: doc?.siteUrl,
        lastSyncAt: doc?.lastSyncAt,
        lastHealthCheckAt: doc?.lastHealthCheckAt,
        lastError: doc?.lastError,
      };
    });

    res.json({ connectors });
  } catch (err) {
    next(err);
  }
});

// Start OAuth 2.0 flow with PKCE + browser-bound state nonce cookie
connectorsRouter.get('/:provider/oauth/start', requireAuth, async (req, res, next) => {
  try {
    const providerParsed = ConnectorProviderSchema.safeParse(req.params.provider);
    if (!providerParsed.success) {
      res.status(400).json({ error: 'Unknown connector provider' });
      return;
    }
    const provider = providerParsed.data;
    const env = getEnv();

    if (!isProviderConfigured(provider)) {
      const varPrefix =
        provider === 'gmail' ? 'GOOGLE' : provider === 'notion' ? 'NOTION' : 'ATLASSIAN';
      res.status(400).json({
        error: `${varPrefix}_CLIENT_ID and ${varPrefix}_CLIENT_SECRET are not configured on the server.`,
        callbackUrl: getCallbackUrl(provider, req),
      });
      return;
    }

    // Evict expired states
    const now = Date.now();
    for (const [k, v] of pendingStates.entries()) {
      if (v.expiresAt <= now) pendingStates.delete(k);
    }
    if (pendingStates.size >= 1000) {
      const oldest = pendingStates.keys().next().value;
      if (oldest) pendingStates.delete(oldest);
    }

    const state = crypto.randomBytes(32).toString('hex');
    const nonce = crypto.randomBytes(32).toString('hex');
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const redirectUri = getCallbackUrl(provider, req);

    pendingStates.set(state, {
      userId: req.user!.id,
      provider,
      nonceHash: sha256Hex(nonce),
      codeVerifier,
      redirectUri,
      expiresAt: now + 10 * 60 * 1000,
    });

    const isHttps = redirectUri.startsWith('https://');
    res.cookie(OAUTH_STATE_COOKIE, nonce, {
      httpOnly: true,
      secure: isHttps,
      sameSite: isHttps ? 'none' : 'lax',
      path: '/',
      maxAge: 10 * 60 * 1000,
    });

    let url = '';

    if (provider === 'gmail') {
      const params = new URLSearchParams({
        client_id: cleanCred(env.GOOGLE_CLIENT_ID)!,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'https://www.googleapis.com/auth/gmail.readonly email',
        access_type: 'offline',
        prompt: 'consent',
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });
      url = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    } else if (provider === 'notion') {
      const params = new URLSearchParams({
        client_id: cleanCred(env.NOTION_CLIENT_ID)!,
        redirect_uri: redirectUri,
        response_type: 'code',
        owner: 'user',
        state,
      });
      url = `https://api.notion.com/v1/oauth/authorize?${params.toString()}`;
    } else {
      const params = new URLSearchParams({
        audience: 'api.atlassian.com',
        client_id: cleanCred(env.ATLASSIAN_CLIENT_ID)!,
        scope: 'read:jira-work read:jira-user offline_access',
        redirect_uri: redirectUri,
        state,
        response_type: 'code',
        prompt: 'consent',
      });
      url = `https://auth.atlassian.com/authorize?${params.toString()}`;
    }

    await recordAuditLog({
      userId: req.user!.id,
      action: `connector.oauth_start.${provider}`,
      req,
    });

    res.json({ url, redirectUri });
  } catch (err) {
    next(err);
  }
});

// OAuth Callback handler (registered with and without trailing slash)
async function handleOAuthCallback(req: Request, res: Response) {
  const providerParsed = ConnectorProviderSchema.safeParse(req.params.provider);
  if (!providerParsed.success) {
    res.status(400).type('html').send('<p>Invalid provider</p>');
    return;
  }
  const provider = providerParsed.data;
  const code = typeof req.query.code === 'string' ? req.query.code : undefined;
  const state = typeof req.query.state === 'string' ? req.query.state : undefined;
  const oauthErr = typeof req.query.error === 'string' ? req.query.error : undefined;
  const cookieNonce = req.cookies?.[OAUTH_STATE_COOKIE] as string | undefined;

  res.clearCookie(OAUTH_STATE_COOKIE, { path: '/' });

  if (oauthErr || !code || !state || !cookieNonce) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(provider, false, oauthErr || 'Missing OAuth callback state'));
    return;
  }

  const entry = pendingStates.get(state);
  pendingStates.delete(state);
  if (!entry || entry.provider !== provider || entry.expiresAt <= Date.now()) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(provider, false, 'Expired or invalid OAuth state'));
    return;
  }

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (
    expectedBuf.length !== actualBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, actualBuf)
  ) {
    res
      .status(400)
      .type('html')
      .send(renderOAuthCallbackHtml(provider, false, 'CSRF state binding verification failed'));
    return;
  }

  const env = getEnv();
  const redirectUri = entry.redirectUri || getCallbackUrl(provider, req);

  try {
    let accessToken = '';
    let refreshToken: string | undefined;
    let expiresAt: Date | undefined;
    let accountEmail: string | undefined;
    let workspaceName: string | undefined;
    let cloudId: string | undefined;
    let siteUrl: string | undefined;

    if (provider === 'gmail') {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: cleanCred(env.GOOGLE_CLIENT_ID)!,
          client_secret: cleanCred(env.GOOGLE_CLIENT_SECRET)!,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          code_verifier: entry.codeVerifier,
        }),
      });
      const data = (await tokenRes.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error_description?: string;
      };
      if (!tokenRes.ok || !data.access_token) {
        throw new Error(data.error_description || 'Google OAuth token exchange failed');
      }
      accessToken = data.access_token;
      refreshToken = data.refresh_token;
      if (data.expires_in) expiresAt = new Date(Date.now() + data.expires_in * 1000);

      const profileRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (profileRes.ok) {
        const profile = (await profileRes.json()) as { emailAddress?: string };
        accountEmail = profile.emailAddress;
      }
    } else if (provider === 'notion') {
      const basic = Buffer.from(
        `${cleanCred(env.NOTION_CLIENT_ID)}:${cleanCred(env.NOTION_CLIENT_SECRET)}`,
      ).toString('base64');
      const tokenRes = await fetch('https://api.notion.com/v1/oauth/token', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
        }),
      });
      const data = (await tokenRes.json()) as {
        access_token?: string;
        workspace_name?: string;
        error?: string;
      };
      if (!tokenRes.ok || !data.access_token) {
        throw new Error(data.error || 'Notion OAuth token exchange failed');
      }
      accessToken = data.access_token;
      workspaceName = data.workspace_name;
    } else {
      const tokenRes = await fetch('https://auth.atlassian.com/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: cleanCred(env.ATLASSIAN_CLIENT_ID)!,
          client_secret: cleanCred(env.ATLASSIAN_CLIENT_SECRET)!,
          code,
          redirect_uri: redirectUri,
        }),
      });
      const data = (await tokenRes.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error_description?: string;
      };
      if (!tokenRes.ok || !data.access_token) {
        throw new Error(data.error_description || 'Atlassian OAuth token exchange failed');
      }
      accessToken = data.access_token;
      refreshToken = data.refresh_token;
      if (data.expires_in) expiresAt = new Date(Date.now() + data.expires_in * 1000);

      const sitesRes = await fetch('https://api.atlassian.com/oauth/token/accessible-resources', {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      });
      if (sitesRes.ok) {
        const sites = (await sitesRes.json()) as Array<{
          id: string;
          name: string;
          url: string;
        }>;
        if (sites[0]) {
          cloudId = sites[0].id;
          workspaceName = sites[0].name;
          siteUrl = sites[0].url;
        }
      }
    }

    await ConnectorModel.findOneAndUpdate(
      { userId: entry.userId, provider },
      {
        $set: {
          status: 'connected',
          scopes: CONNECTOR_READ_ONLY_SCOPES[provider].scopes,
          accountEmail,
          workspaceName,
          cloudId,
          siteUrl,
          encryptedAccessToken: encryptSecret(accessToken),
          ...(refreshToken ? { encryptedRefreshToken: encryptSecret(refreshToken) } : {}),
          tokenExpiresAt: expiresAt,
          lastError: undefined,
          lastHealthCheckAt: new Date(),
        },
      },
      { upsert: true, new: true },
    );

    await recordAuditLog({
      userId: entry.userId,
      action: `connector.connected.${provider}`,
      req,
    });

    res.status(200).type('html').send(renderOAuthCallbackHtml(provider, true));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'OAuth token exchange failed';
    res.status(500).type('html').send(renderOAuthCallbackHtml(provider, false, msg));
  }
}

connectorsRouter.get('/:provider/oauth/callback', handleOAuthCallback);
connectorsRouter.get('/:provider/oauth/callback/', handleOAuthCallback);

// Disconnect & revoke token at provider + delete encrypted tokens from MongoDB
connectorsRouter.post('/:provider/disconnect', requireAuth, async (req, res, next) => {
  try {
    const providerParsed = ConnectorProviderSchema.safeParse(req.params.provider);
    if (!providerParsed.success) {
      res.status(400).json({ error: 'Unknown connector provider' });
      return;
    }
    const provider = providerParsed.data;
    const doc = await ConnectorModel.findOne({ userId: req.user!.id, provider });

    if (doc?.encryptedAccessToken) {
      try {
        const rawAccess = decryptSecret(doc.encryptedAccessToken);
        if (provider === 'gmail') {
          await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(rawAccess)}`, {
            method: 'POST',
          });
        }
      } catch {
        // Always proceed with local token deletion even if upstream revoke fails
      }
    }

    await ConnectorModel.deleteOne({ userId: req.user!.id, provider });

    await recordAuditLog({
      userId: req.user!.id,
      action: `connector.disconnected.${provider}`,
      req,
    });

    res.json({ ok: true, provider, status: 'disconnected' });
  } catch (err) {
    next(err);
  }
});

// Live health check against MCP server + stored token validity
connectorsRouter.get('/:provider/health', requireAuth, async (req, res, next) => {
  try {
    const providerParsed = ConnectorProviderSchema.safeParse(req.params.provider);
    if (!providerParsed.success) {
      res.status(400).json({ error: 'Unknown provider' });
      return;
    }
    const provider = providerParsed.data;
    const mcpHealth = await checkMcpServerHealth(provider);
    const connector = await ConnectorModel.findOne({ userId: req.user!.id, provider });

    if (connector) {
      connector.lastHealthCheckAt = new Date();
      await connector.save();
    }

    res.json({
      provider,
      mcp: mcpHealth,
      connectionStatus: connector?.status ?? 'disconnected',
      lastHealthCheckAt: new Date().toISOString(),
    });
  } catch (err) {
    next(err);
  }
});

// Live read-only MCP test query
const TestQuerySchema = z.object({
  query: z.string().default(''),
});

connectorsRouter.post('/:provider/test-query', requireAuth, async (req, res, next) => {
  try {
    const providerParsed = ConnectorProviderSchema.safeParse(req.params.provider);
    if (!providerParsed.success) {
      res.status(400).json({ error: 'Unknown provider' });
      return;
    }
    const provider = providerParsed.data;
    const body = TestQuerySchema.parse(req.body ?? {});

    const toolCall =
      provider === 'gmail'
        ? { toolName: 'search_messages', rawArgs: { query: body.query, max: 3 } }
        : provider === 'notion'
          ? { toolName: 'search_pages', rawArgs: { query: body.query, pageSize: 3 } }
          : {
              toolName: 'search_issues',
              rawArgs: {
                jql: body.query ? `text ~ "${body.query.replace(/"/g, '')}" ORDER BY updated DESC` : 'ORDER BY updated DESC',
                maxResults: 3,
              },
            };

    const result = await invokeMcpTool({
      userId: req.user!.id,
      provider,
      toolName: toolCall.toolName,
      rawArgs: toolCall.rawArgs,
    });

    res.json({
      ok: true,
      provider,
      toolName: toolCall.toolName,
      transportMode: result.transportMode,
      durationMs: result.durationMs,
      data: result.data,
    });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Test query failed',
    });
  }
});

// Trigger incremental semantic sync
connectorsRouter.post('/:provider/sync', requireAuth, async (req, res, next) => {
  try {
    const providerParsed = ConnectorProviderSchema.safeParse(req.params.provider);
    if (!providerParsed.success) {
      res.status(400).json({ error: 'Unknown provider' });
      return;
    }
    const out = await enqueueConnectorSync(req.user!.id, providerParsed.data);
    res.json({ ok: true, ...out });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Sync failed' });
  }
});

// Generate a real first-question suggestion based on actual connected workspace data
connectorsRouter.get('/onboarding/suggestion', requireAuth, async (req, res, next) => {
  try {
    const connected = await ConnectorModel.find({
      userId: req.user!.id,
      status: 'connected',
    }).lean();

    if (connected.length === 0) {
      res.json({
        connectedCount: 0,
        suggestion: null,
        message: 'Connect Gmail, Notion, or Jira to generate a workspace-grounded first question.',
      });
      return;
    }

    const hints: string[] = [];
    for (const c of connected) {
      try {
        if (c.provider === 'jira') {
          const r = await invokeMcpTool({
            userId: req.user!.id,
            provider: 'jira',
            toolName: 'list_projects',
            rawArgs: {},
          });
          const projects = (r.data.projects as Array<{ name: string; key: string }>) ?? [];
          if (projects[0]) hints.push(`Jira project ${projects[0].name} (${projects[0].key})`);
        } else if (c.provider === 'notion') {
          const r = await invokeMcpTool({
            userId: req.user!.id,
            provider: 'notion',
            toolName: 'search_pages',
            rawArgs: { query: '', pageSize: 2 },
          });
          const pages = (r.data.items as Array<{ title: string }>) ?? [];
          if (pages[0]) hints.push(`Notion page "${pages[0].title}"`);
        } else if (c.provider === 'gmail') {
          const r = await invokeMcpTool({
            userId: req.user!.id,
            provider: 'gmail',
            toolName: 'search_messages',
            rawArgs: { query: 'newer_than:14d', max: 2 },
          });
          const msgs = (r.data.items as Array<{ subject: string }>) ?? [];
          if (msgs[0]) hints.push(`recent email "${msgs[0].subject}"`);
        }
      } catch {
        // skip failing connector hint
      }
    }

    const suggestion =
      hints.length > 0
        ? `Summarize the latest updates and open risks across ${hints.join(', ')}.`
        : `Summarize recent activity and open risks across my connected ${connected
            .map((c) => c.provider)
            .join(', ')} workspace.`;

    res.json({
      connectedCount: connected.length,
      suggestion,
    });
  } catch (err) {
    next(err);
  }
});
