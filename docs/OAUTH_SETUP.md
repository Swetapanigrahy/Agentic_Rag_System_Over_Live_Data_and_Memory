# OAuth Connector Setup Guide (Gmail, Notion, Jira)

NEXUS-MCP uses **strictly read-only** OAuth 2.0 scopes for all three live workspace connectors. Tokens are exchanged server-side, encrypted with AES-256-GCM in MongoDB, and never sent to the browser.

## Callback URLs

Configure the callback URLs matching your environment:

- **Local Development**:
  - Gmail: `http://localhost:3000/api/connectors/gmail/oauth/callback`
  - Notion: `http://localhost:3000/api/connectors/notion/oauth/callback`
  - Jira: `http://localhost:3000/api/connectors/jira/oauth/callback`

- **AI Studio Preview (Dev & Shared)**:
  - Gmail:
    - `https://ais-dev-boupwa3xch2lxow2n3xyrz-1035631414600.asia-east1.run.app/api/connectors/gmail/oauth/callback`
    - `https://ais-pre-boupwa3xch2lxow2n3xyrz-1035631414600.asia-east1.run.app/api/connectors/gmail/oauth/callback`
  - Notion:
    - `https://ais-dev-boupwa3xch2lxow2n3xyrz-1035631414600.asia-east1.run.app/api/connectors/notion/oauth/callback`
    - `https://ais-pre-boupwa3xch2lxow2n3xyrz-1035631414600.asia-east1.run.app/api/connectors/notion/oauth/callback`
  - Jira:
    - `https://ais-dev-boupwa3xch2lxow2n3xyrz-1035631414600.asia-east1.run.app/api/connectors/jira/oauth/callback`
    - `https://ais-pre-boupwa3xch2lxow2n3xyrz-1035631414600.asia-east1.run.app/api/connectors/jira/oauth/callback`

---

## 1. Google (Gmail — Read-Only)

1. Open [Google Cloud Console](https://console.cloud.google.com/) and select or create a project.
2. Enable the **Gmail API** under *APIs & Services -> Library*.
3. Configure the **OAuth Consent Screen** (External or Internal) and add the read-only scope:
   - `https://www.googleapis.com/auth/gmail.readonly`
   - `https://www.googleapis.com/auth/userinfo.email`
4. Under *APIs & Services -> Credentials*, create an **OAuth 2.0 Client ID** (Web Application).
5. Add the Gmail callback URL(s) above to **Authorized redirect URIs**.
6. Set environment secrets:
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`

---

## 2. Notion (Public OAuth Integration)

1. Open [Notion My Integrations](https://www.notion.so/profile/integrations) and click **New integration**.
2. Choose **Public** integration type.
3. Under **Capabilities**, enable **Read content** only (leave Update/Insert content unchecked).
4. Add the Notion callback URL(s) above to **Redirect URIs**.
5. Set environment secrets:
   - `NOTION_CLIENT_ID`
   - `NOTION_CLIENT_SECRET`
6. When connecting inside NEXUS-MCP, select the specific Notion pages/databases you want the agent to search.

---

## 3. Atlassian Jira Cloud (OAuth 2.0 3LO — Read-Only)

1. Open the [Atlassian Developer Console](https://developer.atlassian.com/console/myapps/) and click **Create -> OAuth 2.0 integration**.
2. Go to **Permissions -> Jira API** and configure **Classic/Granular Read-Only Scopes**:
   - `read:jira-work`
   - `read:jira-user`
   - `offline_access`
3. Go to **Authorization -> OAuth 2.0 (3LO)** and add the Jira callback URL(s) above as Callback URL.
4. Copy the Client ID and Secret from **Settings** and set:
   - `ATLASSIAN_CLIENT_ID`
   - `ATLASSIAN_CLIENT_SECRET`

---

## Revoking Access

Clicking **Disconnect** inside `/connectors` immediately revokes the OAuth token with the upstream provider (where supported) and deletes the encrypted credentials from MongoDB.
