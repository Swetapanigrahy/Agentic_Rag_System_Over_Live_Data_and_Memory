import { getEnv } from '../config/env.ts';
import { GeminiLLMProvider } from './providers/gemini.ts';
import { OpenAILLMProvider } from './providers/openai.ts';
import { AnthropicLLMProvider } from './providers/anthropic.ts';
import { CircuitBreaker } from './reliability.ts';
import type { LLMProvider, LLMProviderName } from './types.ts';

const primaryBreaker = new CircuitBreaker(4, 30_000);

function instantiateProvider(name: LLMProviderName): LLMProvider {
  const env = getEnv();
  if (name === 'gemini') {
    return new GeminiLLMProvider(env.GEMINI_API_KEY ?? '');
  }
  if (name === 'openai') {
    return new OpenAILLMProvider(env.OPENAI_API_KEY ?? '');
  }
  return new AnthropicLLMProvider(env.ANTHROPIC_API_KEY ?? '');
}

export interface ActiveAIRuntime {
  primary: LLMProvider;
  fallback: LLMProvider | null;
  embeddingProvider: LLMProvider;
  primaryBreaker: CircuitBreaker;
  modelFast: string;
  modelSmart: string;
  embeddingModel: string;
}

export function getActiveAIRuntime(): ActiveAIRuntime {
  const env = getEnv();
  const primary = instantiateProvider(env.LLM_PROVIDER);

  let fallback: LLMProvider | null = null;
  if (env.LLM_FALLBACK_PROVIDER && env.LLM_FALLBACK_PROVIDER !== env.LLM_PROVIDER) {
    try {
      fallback = instantiateProvider(env.LLM_FALLBACK_PROVIDER);
    } catch {
      fallback = null;
    }
  }

  // Anthropic lacks native embeddings; prefer Gemini or OpenAI when available
  let embeddingProvider: LLMProvider = primary;
  if (primary.name === 'anthropic') {
    if (env.GEMINI_API_KEY && !env.GEMINI_API_KEY.startsWith('MY_')) {
      embeddingProvider = new GeminiLLMProvider(env.GEMINI_API_KEY);
    } else if (env.OPENAI_API_KEY && !env.OPENAI_API_KEY.startsWith('MY_')) {
      embeddingProvider = new OpenAILLMProvider(env.OPENAI_API_KEY);
    }
  }

  return {
    primary,
    fallback,
    embeddingProvider,
    primaryBreaker,
    modelFast: env.LLM_MODEL_FAST,
    modelSmart: env.LLM_MODEL_SMART,
    embeddingModel: env.EMBEDDING_MODEL,
  };
}
