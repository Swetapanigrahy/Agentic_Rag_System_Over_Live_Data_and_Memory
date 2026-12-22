import { calculateTokenCostUsd } from '../../../shared/schemas.ts';
import type { LLMProvider, TokenUsage } from './types.ts';

// ============================================================================
// Circuit Breaker + Exponential Backoff with Jitter + Real Fallback Failover
// ============================================================================
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;
  private readonly threshold: number;
  private readonly resetTimeoutMs: number;

  constructor(threshold = 4, resetTimeoutMs = 30_000) {
    this.threshold = threshold;
    this.resetTimeoutMs = resetTimeoutMs;
  }

  isOpen(): boolean {
    if (this.openedAt === null) return false;
    if (Date.now() - this.openedAt >= this.resetTimeoutMs) {
      this.openedAt = null;
      this.failures = 0;
      return false;
    }
    return true;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openedAt = null;
  }

  recordFailure(): void {
    this.failures += 1;
    if (this.failures >= this.threshold) {
      this.openedAt = Date.now();
    }
  }
}

export function isRetryableProviderError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (/abort|cancel|400|401|403|invalid api key|budget/i.test(msg)) {
    return false;
  }
  return /429|500|502|503|504|timeout|rate limit|ECONNRESET|ETIMEDOUT|fetch failed|unavailable/i.test(
    msg,
  );
}

export async function executeWithRetryAndFallback<T>(params: {
  primary: LLMProvider;
  fallback?: LLMProvider | null;
  primaryBreaker: CircuitBreaker;
  operation: (provider: LLMProvider) => Promise<T>;
  maxRetries?: number;
  baseDelayMs?: number;
  signal?: AbortSignal;
}): Promise<T> {
  const maxRetries = params.maxRetries ?? 2;
  const baseDelayMs = params.baseDelayMs ?? 300;

  let primaryError: unknown;

  if (!params.primaryBreaker.isOpen()) {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (params.signal?.aborted) throw new Error('Operation aborted');
      try {
        const result = await params.operation(params.primary);
        params.primaryBreaker.recordSuccess();
        return result;
      } catch (err) {
        primaryError = err;
        params.primaryBreaker.recordFailure();
        if (attempt < maxRetries && isRetryableProviderError(err)) {
          const jitter = Math.random() * 150;
          await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** attempt + jitter));
          continue;
        }
        break;
      }
    }
  } else {
    primaryError = new Error(`Circuit breaker open for primary provider "${params.primary.name}"`);
  }

  if (params.fallback) {
    return params.operation(params.fallback);
  }

  throw primaryError instanceof Error ? primaryError : new Error('LLM provider call failed');
}

// ============================================================================
// Per-Run & Daily Token / Cost Budget Guard
// ============================================================================
export class BudgetExceededError extends Error {
  readonly code = 'BUDGET_EXCEEDED';
  constructor(message: string) {
    super(message);
    this.name = 'BudgetExceededError';
  }
}

export class RunBudgetTracker {
  private inputTokens = 0;
  private outputTokens = 0;
  private costUsd = 0;
  private readonly maxTokensPerRun: number;
  private readonly maxCostPerRunUsd: number;
  private readonly dailyLimitUsd: number;
  private readonly priorDailySpendUsd: number;

  constructor(limits: {
    maxTokensPerRun: number;
    maxCostPerRunUsd: number;
    dailyLimitUsd: number;
    priorDailySpendUsd?: number;
  }) {
    this.maxTokensPerRun = limits.maxTokensPerRun;
    this.maxCostPerRunUsd = limits.maxCostPerRunUsd;
    this.dailyLimitUsd = limits.dailyLimitUsd;
    this.priorDailySpendUsd = limits.priorDailySpendUsd ?? 0;
  }

  assertCanContinue(): void {
    const totalTokens = this.inputTokens + this.outputTokens;
    if (totalTokens >= this.maxTokensPerRun) {
      throw new BudgetExceededError(
        `Run token budget reached (${totalTokens} / ${this.maxTokensPerRun} tokens).`,
      );
    }
    if (this.costUsd >= this.maxCostPerRunUsd) {
      throw new BudgetExceededError(
        `Run cost budget reached ($${this.costUsd.toFixed(4)} / $${this.maxCostPerRunUsd.toFixed(4)}).`,
      );
    }
    if (this.priorDailySpendUsd + this.costUsd >= this.dailyLimitUsd) {
      throw new BudgetExceededError(
        `Daily user cost limit reached ($${(this.priorDailySpendUsd + this.costUsd).toFixed(4)} / $${this.dailyLimitUsd.toFixed(2)}).`,
      );
    }
  }

  recordUsage(model: string, usage: TokenUsage): number {
    this.inputTokens += usage.inputTokens;
    this.outputTokens += usage.outputTokens;
    const callCost = calculateTokenCostUsd(model, usage.inputTokens, usage.outputTokens);
    this.costUsd = Number((this.costUsd + callCost).toFixed(6));
    return callCost;
  }

  getTotals() {
    return {
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      totalTokens: this.inputTokens + this.outputTokens,
      totalCostUsd: this.costUsd,
    };
  }
}
