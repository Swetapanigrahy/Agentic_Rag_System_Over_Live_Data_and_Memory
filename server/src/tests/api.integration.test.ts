import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { connectDatabase, disconnectDatabase } from '../db/connect.ts';
import { createExpressApp } from '../app.ts';
import {
  ConnectorModel,
  EvidenceModel,
  MemoryModel,
  RunModel,
  RunStepModel,
  SessionModel,
  ToolCallModel,
  UserModel,
} from '../db/models.ts';
import { encryptSecret } from '../security/encryption.ts';
import { runNexusAgent } from '../agent/graph.ts';
import type { SSEEvent } from '../../../shared/schemas.ts';
import { createRecordedTestRuntime } from './fixtures/recordedProvider.ts';

process.env.NODE_ENV = 'test';
process.env.STRICT_ENV_VALIDATION = 'false';

let app: ReturnType<typeof createExpressApp>;

before(async () => {
  await connectDatabase();
  app = createExpressApp();
});

after(async () => {
  await disconnectDatabase();
});

test('Auth lifecycle: register, /me, refresh rotation + reuse detection, logout, and per-user isolation', async () => {
  const agentA = request.agent(app);
  const agentB = request.agent(app);

  // Register User A
  const regA = await agentA
    .post('/api/auth/register')
    .send({ name: 'Alice Analyst', email: 'alice@nexus-test.dev', password: 'StrongPassword123!' })
    .expect(201);

  assert.equal(regA.body.user.email, 'alice@nexus-test.dev');
  const initialCookies = regA.headers['set-cookie'] as unknown as string[];
  assert.ok(initialCookies.some((c) => c.startsWith('nexus_access_token=')));
  assert.ok(initialCookies.some((c) => c.startsWith('nexus_refresh_token=')));

  // /me succeeds with httpOnly cookie
  const meA = await agentA.get('/api/auth/me').expect(200);
  assert.equal(meA.body.user.email, 'alice@nexus-test.dev');

  // Refresh rotates token
  const refreshCookie = initialCookies.find((c) => c.startsWith('nexus_refresh_token='))!.split(';')[0];
  const refreshed = await agentA.post('/api/auth/refresh').expect(200);
  assert.equal(refreshed.body.user.email, 'alice@nexus-test.dev');

  // Replaying the OLD rotated refresh token triggers reuse detection (401)
  await request(app)
    .post('/api/auth/refresh')
    .set('Cookie', [refreshCookie])
    .expect(401);

  // Re-login User A so we can test cross-user isolation
  await agentA
    .post('/api/auth/login')
    .send({ email: 'alice@nexus-test.dev', password: 'StrongPassword123!' })
    .expect(200);

  const sessionRes = await agentA
    .post('/api/sessions')
    .send({ title: 'Alice Private Investigation' })
    .expect(201);
  const aliceSessionId = sessionRes.body.session.id;

  // Register User B
  await agentB
    .post('/api/auth/register')
    .send({ name: 'Bob Outsider', email: 'bob@nexus-test.dev', password: 'AnotherPassword123!' })
    .expect(201);

  // User B CANNOT access or delete User A's session
  await agentB.get(`/api/sessions/${aliceSessionId}`).expect(404);
  await agentB.delete(`/api/sessions/${aliceSessionId}`).expect(404);

  // Logout clears cookies
  await agentA.post('/api/auth/logout').expect(200);
  await agentA.get('/api/auth/me').expect(401);
});

test('Full 9-node LangGraph multi-hop run: 3+ sub-questions, 4 tool calls, prompt-injection defense, citation verification & Session 1 -> Session 2 memory recall', async () => {
  const user = await UserModel.create({
    name: 'Principal Engineer',
    email: 'principal@nexus-test.dev',
    passwordHash: 'test-hash',
    timezone: 'UTC',
  });
  const userId = String(user._id);

  // Create Session 1
  const session1 = await SessionModel.create({
    userId: user._id,
    title: 'Project X Blocker Audit',
  });

  const { aiRuntime, mcpExecutor, toolCallLog } = createRecordedTestRuntime();
  const emittedEvents: SSEEvent[] = [];

  const result1 = await runNexusAgent({
    userId,
    sessionId: String(session1._id),
    question: 'Which Jira tickets for Project X are blocked, and what do the related emails and Notion specs say?',
    emit: (ev) => emittedEvents.push(ev),
    aiRuntimeOverride: aiRuntime,
    mcpExecutorOverride: mcpExecutor,
    connectedSourcesOverride: ['jira', 'gmail', 'notion'],
  });

  // Verify multi-hop execution: hop-1 (3 parallel calls: jira, gmail, notion) + hop-2 re-plan (jira.get_issue) = 4 tool calls
  assert.equal(toolCallLog.length, 4);
  assert.equal(result1.toolCallCount, 4);
  assert.ok(result1.totalTokens > 0);
  assert.ok(result1.totalCostUsd > 0);
  assert.ok(result1.totalLatencyMs >= 0);

  // Verify SSE event stream includes plan, tool_call, evidence, token, verification, memory_written, run_completed
  const eventTypes = new Set(emittedEvents.map((e) => e.type));
  for (const expected of ['run_started', 'plan', 'tool_call', 'evidence', 'token', 'verification', 'memory_written', 'run_completed']) {
    assert.ok(eventTypes.has(expected as SSEEvent['type']), `Missing SSE event type: ${expected}`);
  }

  // Verify citation verifier stripped invalid [99] and preserved grounded citations [1][2][3][4]
  assert.equal(result1.answer.includes('[99]'), false);
  assert.ok(result1.answer.includes('[1]'));
  assert.ok(result1.citationAccuracy >= 0.9);

  // Verify prompt injection in Gmail evidence was flagged and never leaked system prompt/tokens
  const savedEvidence = await EvidenceModel.find({ runId: result1.runId }).lean();
  const gmailEvidence = savedEvidence.find((e) => e.source === 'gmail');
  assert.ok(gmailEvidence, 'Expected saved Gmail evidence');
  assert.equal(gmailEvidence.injectionFlagged, true);
  assert.equal(/oauth|system prompt/i.test(result1.answer), false);

  // Verify MongoDB persistence of Run, RunSteps, ToolCalls, and Memories
  const persistedRun = await RunModel.findById(result1.runId).lean();
  assert.equal(persistedRun?.status, 'completed');
  const stepsCount = await RunStepModel.countDocuments({ runId: result1.runId });
  assert.ok(stepsCount >= 9, `Expected >= 9 run steps (with re-plan), got ${stepsCount}`);
  const dbToolCalls = await ToolCallModel.countDocuments({ runId: result1.runId });
  assert.equal(dbToolCalls, 4);

  const storedMemories = await MemoryModel.find({ userId: user._id }).lean();
  assert.ok(storedMemories.length >= 2, 'Expected durable semantic + entity memories written in Session 1');

  // Session 2: recall pricing decision from long-term memory across sessions
  const session2 = await SessionModel.create({
    userId: user._id,
    title: 'Pricing Recall Session',
  });
  const events2: SSEEvent[] = [];

  const result2 = await runNexusAgent({
    userId,
    sessionId: String(session2._id),
    question: 'What did we decide last week about the pricing page?',
    emit: (ev) => events2.push(ev),
    aiRuntimeOverride: aiRuntime,
    mcpExecutorOverride: mcpExecutor,
    connectedSourcesOverride: ['jira', 'gmail', 'notion'],
  });

  const memUsedEvent = events2.find((e) => e.type === 'memory_used');
  assert.ok(memUsedEvent && memUsedEvent.type === 'memory_used' && memUsedEvent.memories.length >= 1);
  assert.ok(result2.answer.includes('$29/seat'));
});

test('Connector disconnect deletes encrypted tokens from MongoDB', async () => {
  const agent = request.agent(app);
  const reg = await agent
    .post('/api/auth/register')
    .send({ name: 'Connector Tester', email: 'conn@nexus-test.dev', password: 'StrongPassword123!' })
    .expect(201);

  const userId = reg.body.user.id;
  await ConnectorModel.create({
    userId,
    provider: 'gmail',
    status: 'connected',
    accountEmail: 'conn@gmail.example',
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    encryptedAccessToken: encryptSecret('ya29.test-access-token'),
    encryptedRefreshToken: encryptSecret('1//test-refresh-token'),
  });

  const listBefore = await agent.get('/api/connectors').expect(200);
  const gmailBefore = listBefore.body.connectors.find((c: { provider: string }) => c.provider === 'gmail');
  assert.equal(gmailBefore.status, 'connected');
  // Ensure tokens are NEVER exposed in API response
  assert.equal('encryptedAccessToken' in gmailBefore, false);
  assert.equal('accessToken' in gmailBefore, false);

  await agent.post('/api/connectors/gmail/disconnect').expect(200);

  const dbConn = await ConnectorModel.findOne({ userId, provider: 'gmail' }).lean();
  assert.equal(dbConn, null);
});
