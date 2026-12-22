import 'dotenv/config';

/**
 * Real Sandbox Seeder for Notion & Jira Cloud.
 * Populates a REAL user-owned Notion parent page and Jira Cloud project with
 * realistic "Project X" Q2 launch artifacts (issues, blockers, status changes,
 * architecture notes, and a deliberate conflicting pricing decision).
 *
 * ZERO mock data is stored locally — this script makes real authenticated HTTP
 * requests to api.notion.com and your Atlassian Cloud REST API, and fails fast
 * if credentials are missing.
 */

interface SeedConfig {
  notionToken?: string;
  notionParentPageId?: string;
  jiraBaseUrl?: string;
  jiraEmail?: string;
  jiraApiToken?: string;
  jiraProjectKey?: string;
}

function readSeedConfig(): SeedConfig {
  return {
    notionToken: process.env.SANDBOX_NOTION_TOKEN?.trim(),
    notionParentPageId: process.env.SANDBOX_NOTION_PARENT_PAGE_ID?.trim(),
    jiraBaseUrl: process.env.SANDBOX_JIRA_BASE_URL?.trim()?.replace(/\/+$/, ''),
    jiraEmail: process.env.SANDBOX_JIRA_EMAIL?.trim(),
    jiraApiToken: process.env.SANDBOX_JIRA_API_TOKEN?.trim(),
    jiraProjectKey: process.env.SANDBOX_JIRA_PROJECT_KEY?.trim(),
  };
}

async function seedNotion(token: string, parentPageId: string) {
  const headers = {
    Authorization: `Bearer ${token}`,
    'Notion-Version': '2022-06-28',
    'Content-Type': 'application/json',
  };

  const pages = [
    {
      title: 'Project X — Q2 Launch Spec & Pricing Architecture',
      paragraphs: [
        'Executive Summary: Project X migrates enterprise billing from per-seat tiers to hybrid usage + platform pricing ahead of the Q2 launch.',
        'Key Decision (Week 1): Initial draft proposed $49/seat with unlimited MCP tool calls. Superseded in Week 2 review.',
        'Key Decision (Week 2 — Active): Adopted $29/seat base + metered tool executions ($0.002/call over 10k) to protect inference margins.',
        'Known Risks: Atlassian OAuth token rotation latency under burst sync; Stripe webhook idempotency ticket must close before general availability.',
      ],
    },
    {
      title: 'Project X — Weekly Risk & Blocker Review',
      paragraphs: [
        'Blocker 1: Billing webhook retry handler (Jira ticket) is waiting on security sign-off for HMAC timestamp tolerance.',
        'Blocker 2: Enterprise SSO SCIM provisioning slipped 5 days due to Okta sandbox verification.',
        'Mitigation: Keep SCIM behind a workspace feature flag so Project X billing rollout stays on schedule for Friday.',
      ],
    },
    {
      title: 'Pricing Page Copy & Launch Checklist',
      paragraphs: [
        'Decision recorded last week: Remove the legacy Enterprise Contact-Only lock on Starter teams and publish transparent self-serve tiers.',
        'Owner: Product Marketing + Billing Engineering. Dependency: Legal approved the updated DPA addendum on Tuesday.',
      ],
    },
  ];

  const created: string[] = [];
  for (const page of pages) {
    const res = await fetch('https://api.notion.com/v1/pages', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        parent: { page_id: parentPageId },
        properties: {
          title: {
            title: [{ type: 'text', text: { content: page.title } }],
          },
        },
        children: page.paragraphs.map((text) => ({
          object: 'block',
          type: 'paragraph',
          paragraph: {
            rich_text: [{ type: 'text', text: { content: text } }],
          },
        })),
      }),
    });
    if (!res.ok) {
      throw new Error(`Notion API error (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as { id: string; url?: string };
    created.push(`${page.title} -> ${json.url || json.id}`);
  }
  return created;
}

async function seedJira(baseUrl: string, email: string, apiToken: string, projectKey: string) {
  const auth = Buffer.from(`${email}:${apiToken}`).toString('base64');
  const headers = {
    Authorization: `Basic ${auth}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };

  const issues = [
    {
      summary: 'Project X: Stripe billing webhook idempotency & HMAC timestamp check',
      description:
        'Blocked pending security review of 300-second replay window. Related to Q2 billing launch and pricing migration.',
      labels: ['project-x', 'blocked', 'billing'],
      comment:
        'Security team requested strict 180s timestamp tolerance and audit log persistence before unblocking release.',
    },
    {
      summary: 'Project X: Pricing page hybrid tier calculator ($29/seat + metered calls)',
      description:
        'Implements the updated Week 2 pricing decision replacing the earlier $49/seat draft. Depends on legal DPA copy sign-off.',
      labels: ['project-x', 'pricing', 'frontend'],
      comment: 'Updated copy to reflect $29/seat base + 10k included MCP tool calls per workspace.',
    },
    {
      summary: 'Project X: Okta SCIM enterprise provisioning verification',
      description:
        'Blocked by Okta developer sandbox approval delay (5 business days). Agreed to gate behind feature flag for Q2.',
      labels: ['project-x', 'blocked', 'enterprise'],
      comment: 'Confirmed with PM via email thread that SCIM can ship behind a feature flag in Q2.1.',
    },
  ];

  const created: string[] = [];
  for (const item of issues) {
    const res = await fetch(`${baseUrl}/rest/api/3/issue`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        fields: {
          project: { key: projectKey },
          summary: item.summary,
          issuetype: { name: 'Task' },
          labels: item.labels,
          description: {
            type: 'doc',
            version: 1,
            content: [
              {
                type: 'paragraph',
                content: [{ type: 'text', text: item.description }],
              },
            ],
          },
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`Jira API error (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as { key: string };

    await fetch(`${baseUrl}/rest/api/3/issue/${encodeURIComponent(json.key)}/comment`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        body: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: item.comment }],
            },
          ],
        },
      }),
    });

    created.push(`${json.key}: ${item.summary}`);
  }

  return created;
}

async function main() {
  const cfg = readSeedConfig();
  const hasNotion = Boolean(cfg.notionToken && cfg.notionParentPageId);
  const hasJira = Boolean(cfg.jiraBaseUrl && cfg.jiraEmail && cfg.jiraApiToken && cfg.jiraProjectKey);

  if (!hasNotion && !hasJira) {
    console.error(`
[NEXUS-MCP Sandbox Seeder] Missing real API credentials.
This script populates REAL Notion pages and/or Jira Cloud issues in your own test workspace.

To seed Notion, set:
  SANDBOX_NOTION_TOKEN=secret_...
  SANDBOX_NOTION_PARENT_PAGE_ID=<uuid-of-shared-parent-page>

To seed Jira Cloud, set:
  SANDBOX_JIRA_BASE_URL=https://your-site.atlassian.net
  SANDBOX_JIRA_EMAIL=you@example.com
  SANDBOX_JIRA_API_TOKEN=<atlassian-api-token>
  SANDBOX_JIRA_PROJECT_KEY=PRJX

For Gmail, send the real test threads in scripts/seed-sandbox/gmail-demo-emails.md to your test Gmail account.
`);
    process.exit(1);
  }

  if (hasNotion) {
    console.log('Seeding real Notion pages...');
    const pages = await seedNotion(cfg.notionToken!, cfg.notionParentPageId!);
    for (const p of pages) console.log(`  [Notion] Created ${p}`);
  }

  if (hasJira) {
    console.log('Seeding real Jira Cloud issues...');
    const issues = await seedJira(
      cfg.jiraBaseUrl!,
      cfg.jiraEmail!,
      cfg.jiraApiToken!,
      cfg.jiraProjectKey!
    );
    for (const i of issues) console.log(`  [Jira] Created ${i}`);
  }

  console.log('\nDone! Connect your Gmail, Notion, and Jira accounts in NEXUS-MCP to query this live data.');
}

main().catch((err) => {
  console.error('[Sandbox Seeder Error]', err instanceof Error ? err.message : err);
  process.exit(1);
});
