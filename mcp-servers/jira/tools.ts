import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  enforceMcpRateLimit,
  fetchWithRetry,
  loadAndRefreshConnectorToken,
} from '../shared/runtime.ts';

function flattenAdfToText(node: unknown): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(flattenAdfToText).join('');
  if (typeof node === 'object') {
    const obj = node as { type?: string; text?: string; content?: unknown[] };
    if (obj.type === 'text' && typeof obj.text === 'string') return obj.text;
    const inner = Array.isArray(obj.content) ? obj.content.map(flattenAdfToText).join('') : '';
    if (['paragraph', 'heading', 'listItem', 'blockquote'].includes(obj.type ?? '')) {
      return `${inner}\n`;
    }
    return inner;
  }
  return '';
}

function getJiraBaseUrl(cloudId?: string): string {
  if (!cloudId) {
    throw new Error('Jira Cloud site ID (cloudId) is missing. Please reconnect Jira.');
  }
  return `https://api.atlassian.com/ex/jira/${encodeURIComponent(cloudId)}/rest/api/3`;
}

export function createJiraMcpServer(getUserId: () => string): McpServer {
  const server = new McpServer({
    name: 'nexus-mcp-jira',
    version: '1.0.0',
  });

  // Tool 1: search_issues (READ-ONLY)
  server.tool(
    'search_issues',
    'Search Jira Cloud issues via JQL with optional changedSince date filter.',
    {
      jql: z.string().default('ORDER BY updated DESC'),
      changedSince: z.string().optional().describe('ISO or YYYY-MM-DD date for updated >= filter'),
      maxResults: z.number().int().min(1).max(25).default(10),
    },
    async ({ jql, changedSince, maxResults }) => {
      const userId = getUserId();
      enforceMcpRateLimit(userId, 'jira');
      const creds = await loadAndRefreshConnectorToken(userId, 'jira');
      const base = getJiraBaseUrl(creds.cloudId);

      let finalJql = jql.trim() || 'ORDER BY updated DESC';
      if (changedSince && !/updated\s*>=/i.test(finalJql)) {
        const cleanDate = changedSince.slice(0, 10);
        if (/^order\s+by/i.test(finalJql)) {
          finalJql = `updated >= "${cleanDate}" ${finalJql}`;
        } else {
          finalJql = `(${finalJql}) AND updated >= "${cleanDate}"`;
        }
      }

      const res = await fetchWithRetry(`${base}/search/jql`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          jql: finalJql,
          maxResults,
          fields: [
            'summary',
            'status',
            'priority',
            'assignee',
            'reporter',
            'updated',
            'created',
            'labels',
            'description',
            'issuelinks',
          ],
        }),
      });

      if (!res.ok) {
        throw new Error(`Jira search_issues failed (${res.status})`);
      }

      const data = (await res.json()) as {
        issues?: Array<{ key: string; id: string; fields: Record<string, unknown> }>;
      };

      const siteUrl = (creds.siteUrl ?? '').replace(/\/+$/, '');
      const items = (data.issues ?? []).map((issue) => {
        const f = issue.fields ?? {};
        const statusObj = f.status as { name?: string } | undefined;
        const priorityObj = f.priority as { name?: string } | undefined;
        const assigneeObj = f.assignee as { displayName?: string } | undefined;
        return {
          key: issue.key,
          id: issue.id,
          summary: String(f.summary ?? ''),
          status: statusObj?.name ?? 'Unknown',
          priority: priorityObj?.name ?? 'Unspecified',
          assignee: assigneeObj?.displayName ?? 'Unassigned',
          labels: Array.isArray(f.labels) ? f.labels : [],
          updated: String(f.updated ?? ''),
          description: flattenAdfToText(f.description).trim().slice(0, 1200),
          url: siteUrl ? `${siteUrl}/browse/${issue.key}` : undefined,
        };
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ source: 'jira', jql: finalJql, count: items.length, items }),
          },
        ],
      };
    },
  );

  // Tool 2: get_issue (READ-ONLY with comments and changelog)
  server.tool(
    'get_issue',
    'Fetch full Jira issue details including comments and status transition changelog.',
    {
      key: z.string().min(2),
    },
    async ({ key }) => {
      const userId = getUserId();
      enforceMcpRateLimit(userId, 'jira');
      const creds = await loadAndRefreshConnectorToken(userId, 'jira');
      const base = getJiraBaseUrl(creds.cloudId);

      const res = await fetchWithRetry(
        `${base}/issue/${encodeURIComponent(key)}?expand=changelog`,
        {
          headers: {
            Authorization: `Bearer ${creds.accessToken}`,
            Accept: 'application/json',
          },
        },
      );
      if (!res.ok) {
        throw new Error(`Jira get_issue failed (${res.status})`);
      }

      const issue = (await res.json()) as {
        key: string;
        fields: Record<string, unknown>;
        changelog?: {
          histories?: Array<{
            created: string;
            author?: { displayName?: string };
            items: Array<{ field: string; fromString?: string; toString?: string }>;
          }>;
        };
      };

      const f = issue.fields ?? {};
      const commentBlock = f.comment as
        | { comments?: Array<{ author?: { displayName?: string }; created?: string; body?: unknown }> }
        | undefined;
      const comments = (commentBlock?.comments ?? []).slice(-10).map((c) => ({
        author: c.author?.displayName ?? 'Unknown',
        created: c.created ?? '',
        body: flattenAdfToText(c.body).trim().slice(0, 800),
      }));

      const changelog = (issue.changelog?.histories ?? []).slice(-15).map((h) => ({
        created: h.created,
        author: h.author?.displayName ?? 'Unknown',
        changes: h.items.map((i) => ({
          field: i.field,
          from: i.fromString ?? '',
          to: i.toString ?? '',
        })),
      }));

      const siteUrl = (creds.siteUrl ?? '').replace(/\/+$/, '');
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              source: 'jira',
              key: issue.key,
              summary: String(f.summary ?? ''),
              status: (f.status as { name?: string } | undefined)?.name ?? 'Unknown',
              priority: (f.priority as { name?: string } | undefined)?.name ?? 'Unspecified',
              assignee: (f.assignee as { displayName?: string } | undefined)?.displayName ?? 'Unassigned',
              updated: String(f.updated ?? ''),
              description: flattenAdfToText(f.description).trim().slice(0, 2000),
              comments,
              changelog,
              url: siteUrl ? `${siteUrl}/browse/${issue.key}` : undefined,
            }),
          },
        ],
      };
    },
  );

  // Tool 3: list_projects (READ-ONLY)
  server.tool('list_projects', 'List accessible Jira projects.', {}, async () => {
    const userId = getUserId();
    enforceMcpRateLimit(userId, 'jira');
    const creds = await loadAndRefreshConnectorToken(userId, 'jira');
    const base = getJiraBaseUrl(creds.cloudId);

    const res = await fetchWithRetry(`${base}/project/search?maxResults=25`, {
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`Jira list_projects failed (${res.status})`);
    }
    const data = (await res.json()) as {
      values?: Array<{ id: string; key: string; name: string; projectTypeKey?: string }>;
    };
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            source: 'jira',
            projects: (data.values ?? []).map((p) => ({
              id: p.id,
              key: p.key,
              name: p.name,
              type: p.projectTypeKey ?? 'software',
            })),
          }),
        },
      ],
    };
  });

  // Tool 4: get_sprint_issues (READ-ONLY)
  server.tool(
    'get_sprint_issues',
    'Fetch Jira issues in open/active sprints for an optional project key.',
    {
      projectKey: z.string().optional(),
      maxResults: z.number().int().min(1).max(25).default(15),
    },
    async ({ projectKey, maxResults }) => {
      const userId = getUserId();
      enforceMcpRateLimit(userId, 'jira');
      const creds = await loadAndRefreshConnectorToken(userId, 'jira');
      const base = getJiraBaseUrl(creds.cloudId);

      const jql = projectKey
        ? `project = "${projectKey.replace(/"/g, '')}" AND sprint in openSprints() ORDER BY priority DESC, updated DESC`
        : 'sprint in openSprints() ORDER BY priority DESC, updated DESC';

      const res = await fetchWithRetry(`${base}/search/jql`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${creds.accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          jql,
          maxResults,
          fields: ['summary', 'status', 'priority', 'assignee', 'updated', 'labels'],
        }),
      });
      if (!res.ok) {
        throw new Error(`Jira get_sprint_issues failed (${res.status})`);
      }

      const data = (await res.json()) as {
        issues?: Array<{ key: string; fields: Record<string, unknown> }>;
      };
      const siteUrl = (creds.siteUrl ?? '').replace(/\/+$/, '');
      const items = (data.issues ?? []).map((issue) => {
        const f = issue.fields ?? {};
        return {
          key: issue.key,
          summary: String(f.summary ?? ''),
          status: (f.status as { name?: string } | undefined)?.name ?? 'Unknown',
          priority: (f.priority as { name?: string } | undefined)?.name ?? 'Unspecified',
          assignee: (f.assignee as { displayName?: string } | undefined)?.displayName ?? 'Unassigned',
          updated: String(f.updated ?? ''),
          url: siteUrl ? `${siteUrl}/browse/${issue.key}` : undefined,
        };
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ source: 'jira', jql, count: items.length, items }),
          },
        ],
      };
    },
  );

  return server;
}
