import mongoose, { Schema, type Document, type Model, type Types } from 'mongoose';

// ============================================================================
// 1. User
// ============================================================================
export interface IRefreshTokenRecord {
  tokenHash: string;
  family: string;
  expiresAt: Date;
  createdAt: Date;
}

export interface IUser extends Document {
  _id: Types.ObjectId;
  name: string;
  email: string;
  passwordHash: string;
  timezone: string;
  piiRedactionEnabled: boolean;
  onboardingCompleted: boolean;
  refreshTokens: IRefreshTokenRecord[];
  resetPasswordTokenHash?: string;
  resetPasswordExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    passwordHash: { type: String, required: true },
    timezone: { type: String, default: 'UTC' },
    piiRedactionEnabled: { type: Boolean, default: true },
    onboardingCompleted: { type: Boolean, default: false },
    refreshTokens: [
      {
        tokenHash: { type: String, required: true },
        family: { type: String, required: true },
        expiresAt: { type: Date, required: true },
        createdAt: { type: Date, default: Date.now },
      },
    ],
    resetPasswordTokenHash: { type: String },
    resetPasswordExpiresAt: { type: Date },
  },
  { timestamps: true },
);

// ============================================================================
// 2. Session (Short-Term Working Memory)
// ============================================================================
export interface ISession extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  title: string;
  rollingSummary: string;
  evidenceScratchpad: Array<{
    title: string;
    source: string;
    snippet: string;
    addedAt: Date;
  }>;
  lastActiveAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const SessionSchema = new Schema<ISession>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, required: true, default: 'New Investigation' },
    rollingSummary: { type: String, default: '' },
    evidenceScratchpad: [
      {
        title: String,
        source: String,
        snippet: String,
        addedAt: { type: Date, default: Date.now },
      },
    ],
    lastActiveAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);
SessionSchema.index({ userId: 1, lastActiveAt: -1 });

// ============================================================================
// 3. Message
// ============================================================================
export interface IMessage extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  sessionId: Types.ObjectId;
  runId?: Types.ObjectId;
  role: 'user' | 'assistant';
  content: string;
  feedback: 'up' | 'down' | 'none';
  citations: Array<{
    citationIndex: number;
    evidenceId: string;
    source: string;
    title: string;
    snippet: string;
    url?: string;
    timestamp?: string;
    relevanceScore: number;
  }>;
  createdAt: Date;
}

const MessageSchema = new Schema<IMessage>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    sessionId: { type: Schema.Types.ObjectId, ref: 'Session', required: true, index: true },
    runId: { type: Schema.Types.ObjectId, ref: 'Run' },
    role: { type: String, enum: ['user', 'assistant'], required: true },
    content: { type: String, required: true },
    feedback: { type: String, enum: ['up', 'down', 'none'], default: 'none' },
    citations: [
      {
        citationIndex: Number,
        evidenceId: String,
        source: String,
        title: String,
        snippet: String,
        url: String,
        timestamp: String,
        relevanceScore: Number,
      },
    ],
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
MessageSchema.index({ userId: 1, sessionId: 1, createdAt: 1 });

// ============================================================================
// 4. Run (Top-level Agent Execution Trace)
// ============================================================================
export interface IRun extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  sessionId: Types.ObjectId;
  question: string;
  rewrittenQuestion?: string;
  route?: string;
  plan?: Record<string, unknown>;
  answer: string;
  status: 'running' | 'completed' | 'aborted' | 'error';
  errorMessage?: string;
  provider: string;
  modelFast: string;
  modelSmart: string;
  promptVersions: Record<string, string>;
  totalLatencyMs: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  totalCostUsd: number;
  toolCallCount: number;
  replanCount: number;
  citationAccuracy: number;
  verificationSummary?: Record<string, unknown>;
  memoriesUsedIds: string[];
  memoriesWrittenIds: string[];
  langsmithRunId?: string;
  langsmithUrl?: string;
  createdAt: Date;
  updatedAt: Date;
}

const RunSchema = new Schema<IRun>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    sessionId: { type: Schema.Types.ObjectId, ref: 'Session', required: true, index: true },
    question: { type: String, required: true },
    rewrittenQuestion: String,
    route: String,
    plan: Schema.Types.Mixed,
    answer: { type: String, default: '' },
    status: { type: String, enum: ['running', 'completed', 'aborted', 'error'], default: 'running' },
    errorMessage: String,
    provider: { type: String, required: true },
    modelFast: { type: String, required: true },
    modelSmart: { type: String, required: true },
    promptVersions: { type: Schema.Types.Mixed, default: {} },
    totalLatencyMs: { type: Number, default: 0 },
    inputTokens: { type: Number, default: 0 },
    outputTokens: { type: Number, default: 0 },
    totalTokens: { type: Number, default: 0 },
    totalCostUsd: { type: Number, default: 0 },
    toolCallCount: { type: Number, default: 0 },
    replanCount: { type: Number, default: 0 },
    citationAccuracy: { type: Number, default: 1 },
    verificationSummary: Schema.Types.Mixed,
    memoriesUsedIds: [{ type: String }],
    memoriesWrittenIds: [{ type: String }],
    langsmithRunId: String,
    langsmithUrl: String,
  },
  { timestamps: true },
);
RunSchema.index({ userId: 1, createdAt: -1 });

// ============================================================================
// 5. RunStep (Per-Node Execution Waterfall)
// ============================================================================
export interface IRunStep {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  runId: Types.ObjectId;
  node: string;
  iteration: number;
  status: 'completed' | 'error' | 'skipped';
  startedAt: Date;
  endedAt: Date;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  model?: string;
  promptVersion?: string;
  summary: string;
  outputPayload?: Record<string, unknown>;
}

const RunStepSchema = new Schema<IRunStep>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  runId: { type: Schema.Types.ObjectId, ref: 'Run', required: true, index: true },
  node: { type: String, required: true },
  iteration: { type: Number, default: 1 },
  status: { type: String, enum: ['completed', 'error', 'skipped'], default: 'completed' },
  startedAt: { type: Date, required: true },
  endedAt: { type: Date, required: true },
  durationMs: { type: Number, default: 0 },
  inputTokens: { type: Number, default: 0 },
  outputTokens: { type: Number, default: 0 },
  costUsd: { type: Number, default: 0 },
  model: String,
  promptVersion: String,
  summary: { type: String, default: '' },
  outputPayload: Schema.Types.Mixed,
});
RunStepSchema.index({ runId: 1, startedAt: 1 });

// ============================================================================
// 6. ToolCall (Every MCP Tool Invocation)
// ============================================================================
export interface IToolCall extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  runId: Types.ObjectId;
  source: 'gmail' | 'notion' | 'jira' | 'memory';
  toolName: string;
  args: Record<string, unknown>;
  status: 'completed' | 'error';
  durationMs: number;
  resultCount: number;
  outputPreview?: Record<string, unknown>;
  errorMessage?: string;
  createdAt: Date;
}

const ToolCallSchema = new Schema<IToolCall>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    runId: { type: Schema.Types.ObjectId, ref: 'Run', required: true, index: true },
    source: { type: String, enum: ['gmail', 'notion', 'jira', 'memory'], required: true },
    toolName: { type: String, required: true },
    args: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ['completed', 'error'], required: true },
    durationMs: { type: Number, default: 0 },
    resultCount: { type: Number, default: 0 },
    outputPreview: Schema.Types.Mixed,
    errorMessage: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

// ============================================================================
// 7. Evidence (Persisted Citations per Run)
// ============================================================================
export interface IEvidence extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  runId: Types.ObjectId;
  citationIndex: number;
  evidenceId: string;
  source: 'gmail' | 'notion' | 'jira' | 'memory';
  externalId: string;
  title: string;
  snippet: string;
  url?: string;
  author?: string;
  sourceTimestamp?: string;
  relevanceScore: number;
  freshnessScore: number;
  injectionFlagged: boolean;
  kept: boolean;
  createdAt: Date;
}

const EvidenceSchema = new Schema<IEvidence>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    runId: { type: Schema.Types.ObjectId, ref: 'Run', required: true, index: true },
    citationIndex: { type: Number, required: true },
    evidenceId: { type: String, required: true },
    source: { type: String, enum: ['gmail', 'notion', 'jira', 'memory'], required: true },
    externalId: { type: String, required: true },
    title: { type: String, required: true },
    snippet: { type: String, required: true },
    url: String,
    author: String,
    sourceTimestamp: String,
    relevanceScore: { type: Number, default: 0.5 },
    freshnessScore: { type: Number, default: 1.0 },
    injectionFlagged: { type: Boolean, default: false },
    kept: { type: Boolean, default: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

// ============================================================================
// 8. Memory (Long-Term Structured Memory with Vector Embedding + Conflict History)
// ============================================================================
export interface IMemoryHistoryEntry {
  previousContent: string;
  replacedAt: Date;
  reason: string;
  sourceRunId?: string;
}

export interface IMemory extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  type: 'semantic' | 'episodic' | 'entity';
  content: string;
  contentHash: string;
  embedding: number[];
  embeddingModel: string;
  embeddingDimension: number;
  entities: string[];
  importance: number;
  pinned: boolean;
  decay: number;
  history: IMemoryHistoryEntry[];
  sourceRunId?: Types.ObjectId;
  sourceSessionId?: Types.ObjectId;
  createdAt: Date;
  lastUsedAt: Date;
  updatedAt: Date;
}

const MemorySchema = new Schema<IMemory>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: { type: String, enum: ['semantic', 'episodic', 'entity'], required: true, index: true },
    content: { type: String, required: true },
    contentHash: { type: String, required: true, index: true },
    embedding: { type: [Number], default: [] },
    embeddingModel: { type: String, required: true },
    embeddingDimension: { type: Number, default: 0 },
    entities: [{ type: String, index: true }],
    importance: { type: Number, min: 0, max: 1, default: 0.6 },
    pinned: { type: Boolean, default: false, index: true },
    decay: { type: Number, min: 0, max: 1, default: 1.0 },
    history: [
      {
        previousContent: String,
        replacedAt: { type: Date, default: Date.now },
        reason: String,
        sourceRunId: String,
      },
    ],
    sourceRunId: { type: Schema.Types.ObjectId, ref: 'Run' },
    sourceSessionId: { type: Schema.Types.ObjectId, ref: 'Session', index: true },
    lastUsedAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);
MemorySchema.index({ userId: 1, type: 1, pinned: -1, importance: -1 });
MemorySchema.index({ content: 'text', entities: 'text' });

// ============================================================================
// 9. Connector (Encrypted per-user OAuth tokens)
// ============================================================================
export interface IEncryptedTokenField {
  ciphertext: string;
  iv: string;
  authTag: string;
  keyVersion: string;
}

export interface IConnector extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  provider: 'gmail' | 'notion' | 'jira';
  status: 'connected' | 'disconnected' | 'reconnect_needed' | 'error';
  scopes: string[];
  accountEmail?: string;
  workspaceName?: string;
  cloudId?: string; // Jira Cloud site ID
  siteUrl?: string; // Jira Cloud site URL
  encryptedAccessToken?: IEncryptedTokenField;
  encryptedRefreshToken?: IEncryptedTokenField;
  tokenExpiresAt?: Date;
  lastSyncAt?: Date;
  lastHealthCheckAt?: Date;
  lastError?: string;
  createdAt: Date;
  updatedAt: Date;
}

const EncryptedFieldSchema = new Schema<IEncryptedTokenField>(
  {
    ciphertext: { type: String, required: true },
    iv: { type: String, required: true },
    authTag: { type: String, required: true },
    keyVersion: { type: String, required: true },
  },
  { _id: false },
);

const ConnectorSchema = new Schema<IConnector>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    provider: { type: String, enum: ['gmail', 'notion', 'jira'], required: true },
    status: {
      type: String,
      enum: ['connected', 'disconnected', 'reconnect_needed', 'error'],
      default: 'disconnected',
    },
    scopes: [{ type: String }],
    accountEmail: String,
    workspaceName: String,
    cloudId: String,
    siteUrl: String,
    encryptedAccessToken: EncryptedFieldSchema,
    encryptedRefreshToken: EncryptedFieldSchema,
    tokenExpiresAt: Date,
    lastSyncAt: Date,
    lastHealthCheckAt: Date,
    lastError: String,
  },
  { timestamps: true },
);
ConnectorSchema.index({ userId: 1, provider: 1 }, { unique: true });

// ============================================================================
// 10. IndexedItem (Incremental Semantic Index for Fast Freshness-Aware Search)
// ============================================================================
export interface IIndexedItem extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  source: 'gmail' | 'notion' | 'jira';
  externalId: string;
  title: string;
  content: string;
  url?: string;
  contentHash: string;
  sourceUpdatedAt: Date;
  embedding: number[];
  embeddingModel: string;
  embeddingDimension: number;
  metadata?: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
}

const IndexedItemSchema = new Schema<IIndexedItem>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    source: { type: String, enum: ['gmail', 'notion', 'jira'], required: true },
    externalId: { type: String, required: true },
    title: { type: String, required: true },
    content: { type: String, required: true },
    url: String,
    contentHash: { type: String, required: true },
    sourceUpdatedAt: { type: Date, required: true, index: true },
    embedding: { type: [Number], default: [] },
    embeddingModel: { type: String, required: true },
    embeddingDimension: { type: Number, default: 0 },
    metadata: Schema.Types.Mixed,
  },
  { timestamps: true },
);
IndexedItemSchema.index({ userId: 1, source: 1, externalId: 1 }, { unique: true });

// ============================================================================
// 11. EvalCase (Golden Set Built from User's Workspace)
// ============================================================================
export interface IEvalCase extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  question: string;
  expectedFacts: string[];
  expectedSources: Array<'gmail' | 'notion' | 'jira'>;
  tags: string[];
  generatedFromWorkspace: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const EvalCaseSchema = new Schema<IEvalCase>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    question: { type: String, required: true },
    expectedFacts: [{ type: String, required: true }],
    expectedSources: [{ type: String, enum: ['gmail', 'notion', 'jira'] }],
    tags: [{ type: String }],
    generatedFromWorkspace: { type: Boolean, default: false },
  },
  { timestamps: true },
);

// ============================================================================
// 12. EvalResult (Evaluation Harness Run Results Over Time)
// ============================================================================
export interface IEvalCaseOutcome {
  caseId: string;
  question: string;
  runId?: string;
  passed: boolean;
  citationAccuracy: number;
  groundedness: number;
  toolCallCount: number;
  toolEfficiency: number;
  latencyMs: number;
  costUsd: number;
  judgeReasoning: string;
}

export interface IEvalResult extends Document {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  suiteName: string;
  totalCases: number;
  passedCases: number;
  avgCitationAccuracy: number;
  avgGroundedness: number;
  avgToolEfficiency: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  avgCostUsd: number;
  outcomes: IEvalCaseOutcome[];
  createdAt: Date;
}

const EvalResultSchema = new Schema<IEvalResult>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    suiteName: { type: String, default: 'Workspace Golden Set' },
    totalCases: { type: Number, required: true },
    passedCases: { type: Number, required: true },
    avgCitationAccuracy: { type: Number, required: true },
    avgGroundedness: { type: Number, required: true },
    avgToolEfficiency: { type: Number, required: true },
    latencyP50Ms: { type: Number, required: true },
    latencyP95Ms: { type: Number, required: true },
    avgCostUsd: { type: Number, required: true },
    outcomes: [
      {
        caseId: String,
        question: String,
        runId: String,
        passed: Boolean,
        citationAccuracy: Number,
        groundedness: Number,
        toolCallCount: Number,
        toolEfficiency: Number,
        latencyMs: Number,
        costUsd: Number,
        judgeReasoning: String,
      },
    ],
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
EvalResultSchema.index({ userId: 1, createdAt: -1 });

// ============================================================================
// 13. AuditLog (Sensitive Security & Connector Actions — TTL 180 days)
// ============================================================================
export interface IAuditLog extends Document {
  _id: Types.ObjectId;
  userId?: Types.ObjectId;
  action: string;
  resource?: string;
  ipAddress?: string;
  userAgent?: string;
  status: 'success' | 'failure';
  details?: Record<string, unknown>;
  createdAt: Date;
}

const AuditLogSchema = new Schema<IAuditLog>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    action: { type: String, required: true, index: true },
    resource: String,
    ipAddress: String,
    userAgent: String,
    status: { type: String, enum: ['success', 'failure'], default: 'success' },
    details: Schema.Types.Mixed,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
AuditLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 24 * 60 * 60 });

// ============================================================================
// Atlas Vector Search Index Definitions (Applied in Atlas / atlas-local)
// ============================================================================
export const ATLAS_VECTOR_SEARCH_INDEXES = {
  memories: {
    name: 'memory_vector_index',
    type: 'vectorSearch',
    definition: {
      fields: [
        { type: 'vector', path: 'embedding', numDimensions: 768, similarity: 'cosine' },
        { type: 'filter', path: 'userId' },
        { type: 'filter', path: 'type' },
        { type: 'filter', path: 'embeddingModel' },
      ],
    },
  },
  indexeditems: {
    name: 'indexed_item_vector_index',
    type: 'vectorSearch',
    definition: {
      fields: [
        { type: 'vector', path: 'embedding', numDimensions: 768, similarity: 'cosine' },
        { type: 'filter', path: 'userId' },
        { type: 'filter', path: 'source' },
        { type: 'filter', path: 'embeddingModel' },
      ],
    },
  },
};

function getOrCreateModel<T>(name: string, schema: Schema<T>): Model<T> {
  return (mongoose.models[name] as Model<T> | undefined) ?? mongoose.model<T>(name, schema);
}

export const UserModel = getOrCreateModel<IUser>('User', UserSchema);
export const SessionModel = getOrCreateModel<ISession>('Session', SessionSchema);
export const MessageModel = getOrCreateModel<IMessage>('Message', MessageSchema);
export const RunModel = getOrCreateModel<IRun>('Run', RunSchema);
export const RunStepModel = getOrCreateModel<IRunStep>('RunStep', RunStepSchema);
export const ToolCallModel = getOrCreateModel<IToolCall>('ToolCall', ToolCallSchema);
export const EvidenceModel = getOrCreateModel<IEvidence>('Evidence', EvidenceSchema);
export const MemoryModel = getOrCreateModel<IMemory>('Memory', MemorySchema);
export const ConnectorModel = getOrCreateModel<IConnector>('Connector', ConnectorSchema);
export const IndexedItemModel = getOrCreateModel<IIndexedItem>('IndexedItem', IndexedItemSchema);
export const EvalCaseModel = getOrCreateModel<IEvalCase>('EvalCase', EvalCaseSchema);
export const EvalResultModel = getOrCreateModel<IEvalResult>('EvalResult', EvalResultSchema);
export const AuditLogModel = getOrCreateModel<IAuditLog>('AuditLog', AuditLogSchema);
