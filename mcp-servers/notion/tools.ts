import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  enforceMcpRateLimit,
  fetchWithRetry,
  loadAndRefreshConnectorToken,
} from '../shared/runtime.ts';

const NOTION_API_BASE = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';

interface NotionRichText {
  plain_text?: string;
}

interface NotionBlock {
  id: string;
  type: string;
  has_children?: boolean;
  [key: string]: unknown;
}

function extractRichText(arr: unknown): string {
  if (!Array.isArray(arr)) return '';
  return (arr as NotionRichText[]).map((t) => t.plain_text ?? '').join('');
}

function extractPageTitle(page: Record<string, unknown>): string {
  const properties = page.properties as Record<string, Record<string, unknown>> | undefined;
  if (properties) {
    for (const prop of Object.values(properties)) {
      if (prop?.type === 'title' && Array.isArray(prop.title)) {
        const text = extractRichText(prop.title);
        if (text) return text;
      }
    }
  }
  const titleProp = page.title;
  if (Array.isArray(titleProp)) {
    const text = extractRichText(titleProp);
    if (text) return text;
  }
  return 'Untitled Notion Page';
}

export function flattenNotionBlocks(blocks: NotionBlock[]): string {
  const lines: string[] = [];
  for (const block of blocks) {
    const type = block.type;
    const payload = block[type] as Record<string, unknown> | undefined;
    if (!payload) continue;

    if (Array.isArray(payload.rich_text)) {
      const text = extractRichText(payload.rich_text).trim();
      if (!text) continue;
      if (type === 'heading_1') lines.push(`# ${text}`);
      else if (type === 'heading_2') lines.push(`## ${text}`);
      else if (type === 'heading_3') lines.push(`### ${text}`);
      else if (type === 'bulleted_list_item') lines.push(`- ${text}`);
      else if (type === 'numbered_list_item') lines.push(`1. ${text}`);
      else if (type === 'to_do') lines.push(`[${payload.checked ? 'x' : ' '}] ${text}`);
      else if (type === 'callout' || type === 'quote') lines.push(`> ${text}`);
      else if (type === 'code') lines.push(`\`\`\`\n${text}\n\`\`\``);
      else lines.push(text);
    } else if (type === 'child_page' && typeof payload.title === 'string') {
      lines.push(`[Subpage: ${payload.title}]`);
    }
  }
  return lines.join('\n');
}

function notionHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    'Notion-Version': NOTION_VERSION,
    'Content-Type': 'application/json',
  };
}

export function createNotionMcpServer(getUserId: () => string): McpServer {
  const server = new McpServer({
    name: 'nexus-mcp-notion',
    version: '1.0.0',
  });

  // Tool 1: search_pages (READ-ONLY)
  server.tool(
    'search_pages',
    'Search Notion pages and databases shared with the integration.',
    {
      query: z.string().default(''),
      pageSize: z.number().int().min(1).max(20).default(8),
    },
    async ({ query, pageSize }) => {
      const userId = getUserId();
      enforceMcpRateLimit(userId, 'notion');
      const { accessToken } = await loadAndRefreshConnectorToken(userId, 'notion');

      const res = await fetchWithRetry(`${NOTION_API_BASE}/search`, {
        method: 'POST',
        headers: notionHeaders(accessToken),
        body: JSON.stringify({
          query,
          page_size: pageSize,
          sort: { direction: 'descending', timestamp: 'last_edited_time' },
        }),
      });
      if (!res.ok) {
        throw new Error(`Notion search_pages failed (${res.status})`);
      }

      const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
      const items = (data.results ?? []).map((item) => ({
        id: String(item.id ?? ''),
        object: String(item.object ?? 'page'),
        title: extractPageTitle(item),
        url: typeof item.url === 'string' ? item.url : '',
        lastEditedTime: typeof item.last_edited_time === 'string' ? item.last_edited_time : '',
        createdTime: typeof item.created_time === 'string' ? item.created_time : '',
      }));

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ source: 'notion', count: items.length, items }),
          },
        ],
      };
    },
  );

  // Tool 2: get_page (READ-ONLY)
  server.tool(
    'get_page',
    'Retrieve a Notion page metadata and flatten its child blocks into clean text.',
    {
      pageId: z.string().min(1),
    },
    async ({ pageId }) => {
      const userId = getUserId();
      enforceMcpRateLimit(userId, 'notion');
      const { accessToken } = await loadAndRefreshConnectorToken(userId, 'notion');

      const [pageRes, blocksRes] = await Promise.all([
        fetchWithRetry(`${NOTION_API_BASE}/pages/${encodeURIComponent(pageId)}`, {
          headers: notionHeaders(accessToken),
        }),
        fetchWithRetry(`${NOTION_API_BASE}/blocks/${encodeURIComponent(pageId)}/children?page_size=100`, {
          headers: notionHeaders(accessToken),
        }),
      ]);

      if (!pageRes.ok) {
        throw new Error(`Notion get_page failed (${pageRes.status})`);
      }

      const pageData = (await pageRes.json()) as Record<string, unknown>;
      const blocksData = blocksRes.ok
        ? ((await blocksRes.json()) as { results?: NotionBlock[] })
        : { results: [] };

      const contentText = flattenNotionBlocks(blocksData.results ?? []);

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              source: 'notion',
              id: String(pageData.id ?? pageId),
              title: extractPageTitle(pageData),
              url: typeof pageData.url === 'string' ? pageData.url : '',
              lastEditedTime:
                typeof pageData.last_edited_time === 'string' ? pageData.last_edited_time : '',
              content: contentText.slice(0, 6000),
            }),
          },
        ],
      };
    },
  );

  // Tool 3: query_database (READ-ONLY)
  server.tool(
    'query_database',
    'Query rows from a shared Notion database with optional filter and sort.',
    {
      databaseId: z.string().min(1),
      filter: z.record(z.string(), z.unknown()).optional(),
      sorts: z.array(z.record(z.string(), z.unknown())).optional(),
      pageSize: z.number().int().min(1).max(25).default(10),
    },
    async ({ databaseId, filter, sorts, pageSize }) => {
      const userId = getUserId();
      enforceMcpRateLimit(userId, 'notion');
      const { accessToken } = await loadAndRefreshConnectorToken(userId, 'notion');

      const body: Record<string, unknown> = { page_size: pageSize };
      if (filter) body.filter = filter;
      if (sorts) body.sorts = sorts;

      const res = await fetchWithRetry(
        `${NOTION_API_BASE}/databases/${encodeURIComponent(databaseId)}/query`,
        {
          method: 'POST',
          headers: notionHeaders(accessToken),
          body: JSON.stringify(body),
        },
      );
      if (!res.ok) {
        throw new Error(`Notion query_database failed (${res.status})`);
      }

      const data = (await res.json()) as { results?: Array<Record<string, unknown>> };
      const rows = (data.results ?? []).map((row) => ({
        id: String(row.id ?? ''),
        title: extractPageTitle(row),
        url: typeof row.url === 'string' ? row.url : '',
        lastEditedTime: typeof row.last_edited_time === 'string' ? row.last_edited_time : '',
        properties: row.properties ?? {},
      }));

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ source: 'notion', databaseId, count: rows.length, rows }),
          },
        ],
      };
    },
  );

  // Tool 4: get_page_history_metadata (READ-ONLY)
  server.tool(
    'get_page_history_metadata',
    'Get last_edited_time, created_time, and editor IDs for freshness verification.',
    {
      pageId: z.string().min(1),
    },
    async ({ pageId }) => {
      const userId = getUserId();
      enforceMcpRateLimit(userId, 'notion');
      const { accessToken } = await loadAndRefreshConnectorToken(userId, 'notion');

      const res = await fetchWithRetry(`${NOTION_API_BASE}/pages/${encodeURIComponent(pageId)}`, {
        headers: notionHeaders(accessToken),
      });
      if (!res.ok) {
        throw new Error(`Notion get_page_history_metadata failed (${res.status})`);
      }
      const data = (await res.json()) as Record<string, unknown>;
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              source: 'notion',
              id: String(data.id ?? pageId),
              title: extractPageTitle(data),
              url: typeof data.url === 'string' ? data.url : '',
              createdTime: data.created_time,
              createdBy: data.created_by,
              lastEditedTime: data.last_edited_time,
              lastEditedBy: data.last_edited_by,
              archived: Boolean(data.archived),
            }),
          },
        ],
      };
    },
  );

  return server;
}
