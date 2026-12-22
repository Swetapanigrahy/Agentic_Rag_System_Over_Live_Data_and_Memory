import type { z } from 'zod';

export type LLMProviderName = 'gemini' | 'openai' | 'anthropic';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface LLMCallOptions {
  model: string;
  systemInstruction?: string;
  messages: ChatMessage[];
  signal?: AbortSignal;
  thinkingLevel?: 'LOW' | 'MEDIUM' | 'HIGH';
  maxOutputTokens?: number;
}

export interface LLMChatResult {
  text: string;
  usage: TokenUsage;
  model: string;
  provider: LLMProviderName;
}

export interface LLMStructuredResult<T> {
  data: T;
  usage: TokenUsage;
  model: string;
  provider: LLMProviderName;
  attempts: number;
}

export interface LLMStreamChunk {
  text: string;
  done?: boolean;
  usage?: TokenUsage;
}

export interface LLMEmbedResult {
  embeddings: number[][];
  model: string;
  dimension: number;
  provider: LLMProviderName;
}

export interface LLMProvider {
  readonly name: LLMProviderName;
  chat(options: LLMCallOptions): Promise<LLMChatResult>;
  stream(options: LLMCallOptions): AsyncGenerator<LLMStreamChunk, LLMChatResult, void>;
  structured<T>(
    options: LLMCallOptions,
    zodSchema: z.ZodType<T>,
    schemaHint: string,
  ): Promise<LLMStructuredResult<T>>;
  embed(texts: string[], model: string): Promise<LLMEmbedResult>;
  countTokens(text: string): number;
}
