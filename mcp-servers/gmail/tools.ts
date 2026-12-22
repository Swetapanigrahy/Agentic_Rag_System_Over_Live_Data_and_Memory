import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  enforceMcpRateLimit,
  fetchWithRetry,
  loadAndRefreshConnectorToken,
} from '../shared/runtime.ts';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

interface GmailPayloadPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPayloadPart[];
  headers?: Array<{ name: string; value: string }>;
}

function decodeBase64Url(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded, 'base64').toString('utf8');
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function stripQuotedRepliesAndSignatures(text: string): string {
  const lines = text.split(/\r?\n/);
  const cleaned: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    // Standard email signature delimiter
    if (trimmed === '--' || trimmed === '-- ' || /^Sent from my (iPhone|iPad|Android|Pixel)/i.test(trimmed)) {
      break;
    }
    // Common quoted reply header ("On Tue, May 5, 2026 at 10:00 AM Alice wrote:")
    if (/^On .+ wrote:$/i.test(trimmed) || /^-{4,}\s*Original Message\s*-{4,}$/i.test(trimmed)) {
      break;
    }
    if (trimmed.startsWith('>')) {
      continue;
    }
    cleaned.push(line);
  }

  return cleaned.join('\n').trim();
}

export function extractMimeBody(payload?: GmailPayloadPart): string {
  if (!payload) return '';

  const textParts: string[] = [];
  const htmlParts: string[] = [];

  function walk(part: GmailPayloadPart) {
    if (part.mimeType === 'text/plain' && part.body?.data) {
      textParts.push(decodeBase64Url(part.body.data));
    } else if (part.mimeType === 'text/html' && part.body?.data) {
      htmlParts.push(stripHtml(decodeBase64Url(part.body.data)));
    }
    if (part.parts) {
      for (const child of part.parts) {
        walk(child);
      }
    }
  }

  walk(payload);
  const raw = textParts.length > 0 ? textParts.join('\n\n') : htmlParts.join('\n\n');
  return stripQuotedRepliesAndSignatures(raw);
}

function getHeader(headers: Array<{ name: string; value: string }> | undefined, name: string): string {
  if (!headers) return '';
  return headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
}

export function createGmailMcpServer(getUserId: () => string): McpServer {
  const server = new McpServer({
    name: 'nexus-mcp-gmail',
    version: '1.0.0',
  });

  // Tool 1: search_messages (READ-ONLY)
  server.tool(
    'search_messages',
    'Search Gmail messages using Gmail query syntax, optional date range, and labels (read-only).',
    {
      query: z.string().default(''),
      afterDate: z.string().optional().describe('YYYY/MM/DD or YYYY-MM-DD lower bound'),
      beforeDate: z.string().optional().describe('YYYY/MM/DD or YYYY-MM-DD upper bound'),
      labels: z.array(z.string()).optional(),
      max: z.number().int().min(1).max(20).default(8),
    },
    async ({ query, afterDate, beforeDate, labels, max }) => {
      const userId = getUserId();
      enforceMcpRateLimit(userId, 'gmail');
      const { accessToken } = await loadAndRefreshConnectorToken(userId, 'gmail');

      const qParts: string[] = [];
      if (query.trim()) qParts.push(query.trim());
      if (afterDate) qParts.push(`after:${afterDate.replace(/-/g, '/')}`);
      if (beforeDate) qParts.push(`before:${beforeDate.replace(/-/g, '/')}`);

      const params = new URLSearchParams({
        maxResults: String(max),
      });
      if (qParts.length > 0) params.set('q', qParts.join(' '));
      if (labels && labels.length > 0) {
        for (const label of labels) params.append('labelIds', label);
      }

      const listRes = await fetchWithRetry(`${GMAIL_API_BASE}/messages?${params.toString()}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (listRes.status === 401 || listRes.status === 403) {
        throw new Error('Gmail authorization rejected or revoked. Reconnect Gmail.');
      }
      if (!listRes.ok) {
        throw new Error(`Gmail search failed (${listRes.status})`);
      }

      const listData = (await listRes.json()) as {
        messages?: Array<{ id: string; threadId: string }>;
        nextPageToken?: string;
      };

      const messageStubs = (listData.messages ?? []).slice(0, max);
      const messages = await Promise.all(
        messageStubs.map(async (stub) => {
          const msgRes = await fetchWithRetry(
            `${GMAIL_API_BASE}/messages/${encodeURIComponent(stub.id)}?format=full`,
            { headers: { Authorization: `Bearer ${accessToken}` } },
          );
          if (!msgRes.ok) return null;
          const msg = (await msgRes.json()) as {
            id: string;
            threadId: string;
            snippet?: string;
            internalDate?: string;
            labelIds?: string[];
            payload?: GmailPayloadPart;
          };
          const body = extractMimeBody(msg.payload) || msg.snippet || '';
          return {
            id: msg.id,
            threadId: msg.threadId,
            subject: getHeader(msg.payload?.headers, 'Subject') || '(No Subject)',
            from: getHeader(msg.payload?.headers, 'From'),
            to: getHeader(msg.payload?.headers, 'To'),
            date: msg.internalDate
              ? new Date(Number(msg.internalDate)).toISOString()
              : getHeader(msg.payload?.headers, 'Date'),
            labels: msg.labelIds ?? [],
            snippet: body.slice(0, 1200),
            url: `https://mail.google.com/mail/u/0/#inbox/${msg.threadId}`,
          };
        }),
      );

      const validMessages = messages.filter(Boolean);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              source: 'gmail',
              count: validMessages.length,
              hasMore: Boolean(listData.nextPageToken),
              items: validMessages,
            }),
          },
        ],
      };
    },
  );

  // Tool 2: get_thread (READ-ONLY)
  server.tool(
    'get_thread',
    'Fetch all messages in a Gmail thread with parsed MIME bodies and stripped quoted replies.',
    {
      threadId: z.string().min(1),
    },
    async ({ threadId }) => {
      const userId = getUserId();
      enforceMcpRateLimit(userId, 'gmail');
      const { accessToken } = await loadAndRefreshConnectorToken(userId, 'gmail');

      const res = await fetchWithRetry(
        `${GMAIL_API_BASE}/threads/${encodeURIComponent(threadId)}?format=full`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      if (!res.ok) {
        throw new Error(`Gmail get_thread failed (${res.status})`);
      }

      const data = (await res.json()) as {
        id: string;
        messages?: Array<{
          id: string;
          internalDate?: string;
          snippet?: string;
          payload?: GmailPayloadPart;
        }>;
      };

      const parsedMessages = (data.messages ?? []).map((m) => ({
        id: m.id,
        from: getHeader(m.payload?.headers, 'From'),
        subject: getHeader(m.payload?.headers, 'Subject'),
        date: m.internalDate ? new Date(Number(m.internalDate)).toISOString() : '',
        body: (extractMimeBody(m.payload) || m.snippet || '').slice(0, 2000),
      }));

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              source: 'gmail',
              threadId: data.id,
              url: `https://mail.google.com/mail/u/0/#inbox/${data.id}`,
              messages: parsedMessages,
            }),
          },
        ],
      };
    },
  );

  // Tool 3: list_labels (READ-ONLY)
  server.tool(
    'list_labels',
    'List available Gmail labels in the connected mailbox.',
    {},
    async () => {
      const userId = getUserId();
      enforceMcpRateLimit(userId, 'gmail');
      const { accessToken } = await loadAndRefreshConnectorToken(userId, 'gmail');

      const res = await fetchWithRetry(`${GMAIL_API_BASE}/labels`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) {
        throw new Error(`Gmail list_labels failed (${res.status})`);
      }
      const data = (await res.json()) as { labels?: Array<{ id: string; name: string; type: string }> };
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              source: 'gmail',
              labels: (data.labels ?? []).map((l) => ({ id: l.id, name: l.name, type: l.type })),
            }),
          },
        ],
      };
    },
  );

  return server;
}
