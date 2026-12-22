# Production Deployment Guide

## Recommended Production Topology

| Component | Recommended Host | Notes |
| --- | --- | --- |
| Express API + LangGraph Server | Render, Railway, or Fly.io | Node 20+, HTTPS enabled, `STRICT_ENV_VALIDATION=true` |
| Static React Client (optional split) | Vercel or Netlify (or served by Express `dist/`) | Point `VITE_API_URL` or proxy `/api` to server |
| MCP Servers (`gmail`, `notion`, `jira`) | Private Render/Fly/Railway internal services | Bind to private network, share `MCP_SERVICE_SECRET` |
| Database + Vector Search | MongoDB Atlas (Free M0 or M10+) | Create `memories_vector_index` and `indexed_items_vector_index` |
| Queue + Rate Limit Store | Upstash Redis or Redis Cloud | TLS `rediss://` URL in `REDIS_URL` |
| Tracing | LangSmith | Set `LANGCHAIN_TRACING_V2=true` + `LANGSMITH_API_KEY` |

## 1. MongoDB Atlas Vector Search Indexes

Create these two Vector Search indexes in Atlas (replace `numDimensions` with `3072` for `gemini-embedding-2` or `1536` for `text-embedding-3-small`):

### `memories` collection — index name: `memories_vector_index`
```json
{
  "fields": [
    {
      "type": "vector",
      "path": "embedding",
      "numDimensions": 3072,
      "similarity": "cosine"
    },
    {
      "type": "filter",
      "path": "userId"
    },
    {
      "type": "filter",
      "path": "type"
    },
    {
      "type": "filter",
      "path": "status"
    }
  ]
}
```

### `indexeditems` collection — index name: `indexed_items_vector_index`
```json
{
  "fields": [
    {
      "type": "vector",
      "path": "embedding",
      "numDimensions": 3072,
      "similarity": "cosine"
    },
    {
      "type": "filter",
      "path": "userId"
    },
    {
      "type": "filter",
      "path": "provider"
    }
  ]
}
```

## 2. Generating Production Secrets

```bash
# 32-byte AES-256-GCM key (64 hex chars)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# JWT access, refresh, and MCP service secrets
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## 3. Health Checks & Monitoring

- Liveness: `GET /api/health`
- Readiness (checks MongoDB connection + Redis + MCP servers): `GET /api/ready`
- OpenAPI 3.1 Specification: `GET /api/docs`

## 4. Local Docker Full Stack

```bash
cp .env.example .env
# Fill in your real GEMINI_API_KEY (or OPENAI_API_KEY/ANTHROPIC_API_KEY) and OAuth credentials
docker compose up --build
```
