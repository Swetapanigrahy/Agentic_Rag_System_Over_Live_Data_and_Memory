import { z } from 'zod';

// ============================================================================
// Connector & Source Types
// ============================================================================
export const ConnectorProviderSchema = z.enum(['gmail', 'notion', 'jira']);
export type ConnectorProvider = z.infer<typeof ConnectorProviderSchema>;

export const ConnectorStatusSchema = z.enum([
  'connected',
  'disconnected',
  'reconnect_needed',
  'not_configured',
  'error',
]);
export type ConnectorStatus = z.infer<typeof ConnectorStatusSchema>;

export const CONNECTOR_READ_ONLY_SCOPES: Record<
  ConnectorProvider,
  { scopes: string[]; plainLanguage: string[]; description: string }
> = {
  gmail: {
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    plainLanguage: [
      'Read email subjects, metadata, and message threads',
      'List Gmail labels for search filtering',
      'No permission to send, draft, modify, or delete emails',
    ],
    description: 'Read-only access to Gmail messages and threads via Google OAuth 2.0.',
  },
  notion: {
    scopes: ['read_content'],
    plainLanguage: [
      'Read pages and databases explicitly shared with the NEXUS-MCP integration',
      'Read last-edited timestamps and editor metadata for freshness checks',
      'No permission to edit, insert, or delete Notion blocks',
    ],
    description: 'Read-only access to shared Notion pages and databases.',
  },
  jira: {
    scopes: ['read:jira-work', 'read:jira-user', 'offline_access'],
    plainLanguage: [
      'Search Jira issues with JQL, read comments, sprint status, and changelogs',
      'Read project lists and issue assignees',
      'No permission to create, transition, comment on, or delete issues',
    ],
    description: 'Read-only access to Jira Cloud projects, issues, sprints, and changelogs.',
  },
};

// ============================================================================
// Agent Routing, Planning & Verification Schemas
// ============================================================================
export const RouteCategorySchema = z.enum([
  'simple',
  'multi_hop',
  'memory_only',
  'chit_chat',
]);
export type RouteCategory = z.infer<typeof RouteCategorySchema>;

export const RouterOutputSchema = z.object({
  route: RouteCategorySchema,
  reasoning: z.string().min(1),
  requiresLiveSources: z.boolean(),
  suggestedSources: z.array(ConnectorProviderSchema),
});
export type RouterOutput = z.infer<typeof RouterOutputSchema>;

export const QueryRewriteOutputSchema = z.object({
  rewrittenQuery: z.string().min(1),
  resolvedTimeRange: z
    .object({
      label: z.string(),
      startIso: z.string().optional(),
      endIso: z.string().optional(),
    })
    .optional(),
  expandedTerms: z.array(z.string()).default([]),
  resolvedEntities: z.array(z.string()).default([]),
});
export type QueryRewriteOutput = z.infer<typeof QueryRewriteOutputSchema>;

export const PlanSubQuestionSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  targetSource: z.enum(['gmail', 'notion', 'jira', 'memory']),
  toolName: z.string().min(1),
  toolArgs: z.record(z.string(), z.unknown()).default({}),
  dependsOn: z.array(z.string()).default([]),
  parallelizable: z.boolean().default(true),
  rationale: z.string().default(''),
});
export type PlanSubQuestion = z.infer<typeof PlanSubQuestionSchema>;

export const AgentPlanSchema = z.object({
  goal: z.string().min(1),
  strategy: z.string().min(1),
  subQuestions: z.array(PlanSubQuestionSchema).min(1).max(8),
  requiresCrossSourceSynthesis: z.boolean().default(false),
});
export type AgentPlan = z.infer<typeof AgentPlanSchema>;

export const EvidenceItemSchema = z.object({
  citationIndex: z.number().int().positive(),
  id: z.string().min(1),
  source: z.enum(['gmail', 'notion', 'jira', 'memory']),
  externalId: z.string(),
  title: z.string(),
  snippet: z.string(),
  url: z.string().optional(),
  author: z.string().optional(),
  timestamp: z.string().optional(),
  relevanceScore: z.number().min(0).max(1),
  freshnessScore: z.number().min(0).max(1).default(1),
  injectionFlagged: z.boolean().default(false),
  contradictionNote: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

export const EvidenceGradeOutputSchema = z.object({
  sufficient: z.boolean(),
  overallRelevance: z.number().min(0).max(1),
  keptEvidenceIds: z.array(z.string()),
  droppedEvidenceIds: z.array(z.string()).default([]),
  contradictions: z.array(z.string()).default([]),
  gaps: z.array(z.string()).default([]),
  shouldReplan: z.boolean(),
  replanHint: z.string().optional(),
});
export type EvidenceGradeOutput = z.infer<typeof EvidenceGradeOutputSchema>;

export const CitationCheckItemSchema = z.object({
  claim: z.string(),
  citationIndex: z.number().int().positive(),
  supported: z.boolean(),
  reason: z.string(),
});

export const CitationVerifierOutputSchema = z.object({
  verified: z.boolean(),
  citationAccuracy: z.number().min(0).max(1),
  checks: z.array(CitationCheckItemSchema).default([]),
  unsupportedClaims: z.array(z.string()).default([]),
  revisedAnswer: z.string().optional(),
});
export type CitationVerifierOutput = z.infer<typeof CitationVerifierOutputSchema>;

// ============================================================================
// Persistent Memory Schemas
// ============================================================================
export const MemoryTypeSchema = z.enum(['semantic', 'episodic', 'entity']);
export type MemoryType = z.infer<typeof MemoryTypeSchema>;

export const ExtractedMemoryItemSchema = z.object({
  type: MemoryTypeSchema,
  content: z.string().min(5).max(1000),
  entities: z.array(z.string()).default([]),
  importance: z.number().min(0).max(1),
  supersedesTopic: z.string().optional(),
});

export const MemoryWriterOutputSchema = z.object({
  shouldStore: z.boolean(),
  memories: z.array(ExtractedMemoryItemSchema).default([]),
  sessionSummaryUpdate: z.string().optional(),
});
export type MemoryWriterOutput = z.infer<typeof MemoryWriterOutputSchema>;

// ============================================================================
// Typed SSE Event Schema (Chat Stream)
// ============================================================================
export const AgentNodeNameSchema = z.enum([
  'router',
  'memoryRetrieve',
  'queryRewrite',
  'planner',
  'toolExecutor',
  'evidenceGrader',
  'synthesizer',
  'citationVerifier',
  'memoryWrite',
]);
export type AgentNodeName = z.infer<typeof AgentNodeNameSchema>;

export type SSEEvent =
  | {
      type: 'run_started';
      runId: string;
      sessionId: string;
      timestamp: string;
      langsmithUrl?: string;
    }
  | {
      type: 'node_start';
      node: AgentNodeName;
      iteration: number;
      timestamp: string;
    }
  | {
      type: 'node_end';
      node: AgentNodeName;
      iteration: number;
      durationMs: number;
      tokens: number;
      costUsd: number;
      summary: string;
      data?: unknown;
      timestamp: string;
    }
  | {
      type: 'plan';
      plan: AgentPlan;
      iteration: number;
    }
  | {
      type: 'tool_call';
      toolCallId: string;
      source: ConnectorProvider | 'memory';
      toolName: string;
      args: Record<string, unknown>;
      status: 'running' | 'completed' | 'error';
      durationMs?: number;
      resultCount?: number;
      error?: string;
    }
  | {
      type: 'evidence';
      items: EvidenceItem[];
      contradictions: string[];
      gaps: string[];
    }
  | {
      type: 'memory_used';
      memories: Array<{
        id: string;
        type: MemoryType;
        content: string;
        importance: number;
        score: number;
      }>;
    }
  | {
      type: 'token';
      text: string;
    }
  | {
      type: 'verification';
      result: CitationVerifierOutput;
    }
  | {
      type: 'memory_written';
      createdCount: number;
      mergedCount: number;
    }
  | {
      type: 'run_completed';
      runId: string;
      messageId: string;
      answer: string;
      totalLatencyMs: number;
      totalTokens: number;
      totalCostUsd: number;
      citationAccuracy: number;
      toolCallCount: number;
      langsmithUrl?: string;
    }
  | {
      type: 'error';
      code: string;
      message: string;
      recoverable?: boolean;
    };

// ============================================================================
// Auth & API Request Schemas
// ============================================================================
export const RegisterInputSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email: z.string().trim().email('Please enter a valid email address').toLowerCase(),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128)
    .regex(/[A-Z]/, 'Password must contain an uppercase letter')
    .regex(/[0-9]/, 'Password must contain a number'),
  timezone: z.string().default('UTC'),
});

export const LoginInputSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1, 'Password is required'),
});

export const ForgotPasswordInputSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
});

export const ResetPasswordInputSchema = z.object({
  token: z.string().min(16),
  password: z
    .string()
    .min(8)
    .max(128)
    .regex(/[A-Z]/, 'Password must contain an uppercase letter')
    .regex(/[0-9]/, 'Password must contain a number'),
});

export const ChatStreamInputSchema = z.object({
  sessionId: z.string().optional(),
  question: z.string().trim().min(1, 'Question cannot be empty').max(4000),
  timezone: z.string().optional(),
});

export const MemoryUpdateSchema = z.object({
  content: z.string().trim().min(3).max(1000).optional(),
  type: MemoryTypeSchema.optional(),
  importance: z.number().min(0).max(1).optional(),
  pinned: z.boolean().optional(),
  entities: z.array(z.string().trim().min(1)).optional(),
});

export const EvalCaseCreateSchema = z.object({
  question: z.string().trim().min(5).max(1000),
  expectedFacts: z.array(z.string().trim().min(1)).min(1),
  expectedSources: z.array(ConnectorProviderSchema).default([]),
  tags: z.array(z.string().trim().min(1)).default([]),
});

export const MessageFeedbackSchema = z.object({
  feedback: z.enum(['up', 'down', 'none']),
});

// ============================================================================
// Pricing Table (USD per 1M tokens)
// ============================================================================
export const MODEL_PRICING_PER_1M: Record<
  string,
  { inputUsd: number; outputUsd: number }
> = {
  'gemini-3.5-flash-lite': { inputUsd: 0.075, outputUsd: 0.3 },
  'gemini-4-hydrogen': { inputUsd: 0.15, outputUsd: 0.6 },
  'gemini-4-neon': { inputUsd: 1.25, outputUsd: 5.0 },
  'gemini-4-carbon': { inputUsd: 2.5, outputUsd: 10.0 },
  'gemini-embedding-2': { inputUsd: 0.02, outputUsd: 0.0 },
  'gpt-4o-mini': { inputUsd: 0.15, outputUsd: 0.6 },
  'gpt-4o': { inputUsd: 2.5, outputUsd: 10.0 },
  'text-embedding-3-small': { inputUsd: 0.02, outputUsd: 0.0 },
  'claude-3-5-haiku-latest': { inputUsd: 0.8, outputUsd: 4.0 },
  'claude-3-7-sonnet-latest': { inputUsd: 3.0, outputUsd: 15.0 },
};

export function calculateTokenCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = MODEL_PRICING_PER_1M[model] ?? { inputUsd: 0.25, outputUsd: 1.0 };
  const cost =
    (Math.max(0, inputTokens) / 1_000_000) * pricing.inputUsd +
    (Math.max(0, outputTokens) / 1_000_000) * pricing.outputUsd;
  return Number(cost.toFixed(6));
}
