import crypto from 'node:crypto';
import { Client as LangSmithClient } from 'langsmith';
import { getEnv } from '../config/env.ts';
import { redactObjectForTrace } from '../security/promptGuard.ts';
import { logger } from '../config/logger.ts';

export class RunTracer {
  private readonly client: LangSmithClient | null;
  private readonly projectName: string;
  private readonly redactPii: boolean;
  readonly rootRunId: string;
  readonly enabled: boolean;

  constructor(options: { redactPii: boolean }) {
    const env = getEnv();
    this.projectName = env.LANGSMITH_PROJECT;
    this.redactPii = options.redactPii;
    this.rootRunId = crypto.randomUUID();
    this.enabled = Boolean(
      env.LANGSMITH_TRACING && env.LANGSMITH_API_KEY && !env.LANGSMITH_API_KEY.startsWith('MY_'),
    );

    this.client = this.enabled
      ? new LangSmithClient({
          apiKey: env.LANGSMITH_API_KEY,
        })
      : null;
  }

  getLangSmithUrl(): string | undefined {
    if (!this.enabled) return undefined;
    return `https://smith.langchain.com/o/default/projects/p/${encodeURIComponent(
      this.projectName,
    )}/r/${this.rootRunId}`;
  }

  async startRootRun(params: {
    name: string;
    inputs: Record<string, unknown>;
    tags: string[];
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.createRun({
        id: this.rootRunId,
        name: params.name,
        run_type: 'chain',
        project_name: this.projectName,
        inputs: redactObjectForTrace(params.inputs, this.redactPii),
        extra: {
          tags: params.tags,
          metadata: redactObjectForTrace(params.metadata ?? {}, this.redactPii),
        },
        start_time: Date.now(),
      });
    } catch (err) {
      logger.warn({ err }, 'LangSmith startRootRun failed (continuing run)');
    }
  }

  async logChildStep(params: {
    name: string;
    runType: 'llm' | 'tool' | 'chain' | 'retriever';
    inputs: Record<string, unknown>;
    outputs: Record<string, unknown>;
    tags: string[];
    startTime: number;
    endTime: number;
    error?: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.client) return;
    try {
      const childId = crypto.randomUUID();
      await this.client.createRun({
        id: childId,
        parent_run_id: this.rootRunId,
        name: params.name,
        run_type: params.runType,
        project_name: this.projectName,
        inputs: redactObjectForTrace(params.inputs, this.redactPii),
        outputs: redactObjectForTrace(params.outputs, this.redactPii),
        error: params.error,
        extra: {
          tags: params.tags,
          metadata: redactObjectForTrace(params.metadata ?? {}, this.redactPii),
        },
        start_time: params.startTime,
        end_time: params.endTime,
      });
    } catch (err) {
      logger.warn({ err, step: params.name }, 'LangSmith logChildStep failed');
    }
  }

  async endRootRun(params: {
    outputs: Record<string, unknown>;
    error?: string;
  }): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.updateRun(this.rootRunId, {
        outputs: redactObjectForTrace(params.outputs, this.redactPii),
        error: params.error,
        end_time: Date.now(),
      });
    } catch (err) {
      logger.warn({ err }, 'LangSmith endRootRun failed');
    }
  }
}
