import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { z } from 'zod';
import type {
  LLMCallOptions,
  LLMChatResult,
  LLMEmbedResult,
  LLMProvider,
  LLMStreamChunk,
  LLMStructuredResult,
  TokenUsage,
} from '../types.ts';

function extractJsonString(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

function approxTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function buildGeminiContents(options: LLMCallOptions) {
  return options.messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
}

function resolveThinkingConfig(model: string, level?: 'LOW' | 'MEDIUM' | 'HIGH') {
  if (!level) return undefined;
  // ThinkingLevel is supported on Gemini 3 and Gemini 4 series models
  if (!/^gemini-(3|4)/i.test(model)) return undefined;
  const map: Record<'LOW' | 'MEDIUM' | 'HIGH', ThinkingLevel> = {
    LOW: ThinkingLevel.LOW,
    MEDIUM: ThinkingLevel.MEDIUM,
    HIGH: ThinkingLevel.HIGH,
  };
  return { thinkingLevel: map[level] };
}

const GEMINI_FALLBACK_MODEL = 'gemini-3.5-flash-lite';

function isTransientGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  if (/abort|cancel|400|401|403|api key/i.test(msg)) return false;
  return /429|500|502|503|504|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|timeout|fetch failed/i.test(
    msg,
  );
}

export class GeminiLLMProvider implements LLMProvider {
  readonly name = 'gemini' as const;
  private readonly ai: GoogleGenAI;

  constructor(apiKey: string) {
    if (!apiKey || apiKey.startsWith('MY_')) {
      throw new Error('GEMINI_API_KEY is missing or unconfigured.');
    }
    this.ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }

  countTokens(text: string): number {
    return approxTokens(text);
  }

  async chat(options: LLMCallOptions): Promise<LLMChatResult> {
    if (options.signal?.aborted) {
      throw new Error('Request aborted');
    }

    const systemParts = [
      options.systemInstruction,
      ...options.messages.filter((m) => m.role === 'system').map((m) => m.content),
    ].filter(Boolean);

    const runChat = async (modelName: string): Promise<LLMChatResult> => {
      const thinkingConfig = resolveThinkingConfig(modelName, options.thinkingLevel);
      const response = await this.ai.models.generateContent({
        model: modelName,
        contents: buildGeminiContents(options),
        config: {
          systemInstruction: systemParts.join('\n\n') || undefined,
          ...(thinkingConfig ? { thinkingConfig } : {}),
          ...(options.maxOutputTokens ? { maxOutputTokens: options.maxOutputTokens } : {}),
          abortSignal: options.signal,
        },
      });

      const text = response.text ?? '';
      const meta = response.usageMetadata;
      const inputTokens =
        meta?.promptTokenCount ??
        this.countTokens(options.messages.map((m) => m.content).join('\n') + (options.systemInstruction ?? ''));
      const outputTokens = meta?.candidatesTokenCount ?? this.countTokens(text);

      return {
        text,
        usage: {
          inputTokens,
          outputTokens,
          totalTokens: meta?.totalTokenCount ?? inputTokens + outputTokens,
        },
        model: modelName,
        provider: 'gemini',
      };
    };

    try {
      return await runChat(options.model);
    } catch (err) {
      if (isTransientGeminiError(err) && options.model !== GEMINI_FALLBACK_MODEL && !options.signal?.aborted) {
        return runChat(GEMINI_FALLBACK_MODEL);
      }
      throw err;
    }
  }

  async *stream(options: LLMCallOptions): AsyncGenerator<LLMStreamChunk, LLMChatResult, void> {
    if (options.signal?.aborted) {
      throw new Error('Request aborted');
    }

    const systemParts = [
      options.systemInstruction,
      ...options.messages.filter((m) => m.role === 'system').map((m) => m.content),
    ].filter(Boolean);

    const runStreamWithModel = async (modelName: string) => {
      const thinkingConfig = resolveThinkingConfig(modelName, options.thinkingLevel);
      return this.ai.models.generateContentStream({
        model: modelName,
        contents: buildGeminiContents(options),
        config: {
          systemInstruction: systemParts.join('\n\n') || undefined,
          ...(thinkingConfig ? { thinkingConfig } : {}),
          ...(options.maxOutputTokens ? { maxOutputTokens: options.maxOutputTokens } : {}),
          abortSignal: options.signal,
        },
      });
    };

    const modelsToTry =
      options.model !== GEMINI_FALLBACK_MODEL
        ? [options.model, GEMINI_FALLBACK_MODEL]
        : [options.model];

    let fullText = '';
    let lastUsage: TokenUsage | undefined;
    let activeModel = options.model;
    let lastErr: unknown;

    for (let i = 0; i < modelsToTry.length; i++) {
      activeModel = modelsToTry[i];
      try {
        const streamResponse = await runStreamWithModel(activeModel);
        for await (const chunk of streamResponse) {
          if (options.signal?.aborted) {
            throw new Error('Stream aborted by user');
          }
          const delta = chunk.text ?? '';
          if (delta) {
            fullText += delta;
            yield { text: delta };
          }
          if (chunk.usageMetadata) {
            const inp = chunk.usageMetadata.promptTokenCount ?? 0;
            const out = chunk.usageMetadata.candidatesTokenCount ?? 0;
            lastUsage = {
              inputTokens: inp,
              outputTokens: out,
              totalTokens: chunk.usageMetadata.totalTokenCount ?? inp + out,
            };
          }
        }
        lastErr = undefined;
        break;
      } catch (err) {
        lastErr = err;
        // Only fall back if no tokens have been streamed yet and error is transient
        if (fullText.length === 0 && i < modelsToTry.length - 1 && isTransientGeminiError(err) && !options.signal?.aborted) {
          continue;
        }
        throw err;
      }
    }

    if (lastErr) {
      throw lastErr;
    }

    const finalUsage = lastUsage ?? {
      inputTokens: this.countTokens(options.messages.map((m) => m.content).join('\n')),
      outputTokens: this.countTokens(fullText),
      totalTokens:
        this.countTokens(options.messages.map((m) => m.content).join('\n')) +
        this.countTokens(fullText),
    };

    return {
      text: fullText,
      usage: finalUsage,
      model: activeModel,
      provider: 'gemini',
    };
  }

  async structured<T>(
    options: LLMCallOptions,
    zodSchema: z.ZodType<T>,
    schemaHint: string,
  ): Promise<LLMStructuredResult<T>> {
    const messages = [...options.messages];
    let totalInput = 0;
    let totalOutput = 0;
    let lastError = '';

    for (let attempt = 1; attempt <= 3; attempt++) {
      if (options.signal?.aborted) {
        throw new Error('Request aborted');
      }

      const systemParts = [
        options.systemInstruction,
        ...messages.filter((m) => m.role === 'system').map((m) => m.content),
        `Respond ONLY with valid JSON matching this schema:\n${schemaHint}`,
      ].filter(Boolean);

      let activeModel = options.model;
      let response;
      try {
        const thinkingConfig = resolveThinkingConfig(activeModel, options.thinkingLevel);
        response = await this.ai.models.generateContent({
          model: activeModel,
          contents: buildGeminiContents({ ...options, messages }),
          config: {
            systemInstruction: systemParts.join('\n\n'),
            responseMimeType: 'application/json',
            ...(thinkingConfig ? { thinkingConfig } : {}),
            abortSignal: options.signal,
          },
        });
      } catch (err) {
        if (isTransientGeminiError(err) && activeModel !== GEMINI_FALLBACK_MODEL && !options.signal?.aborted) {
          activeModel = GEMINI_FALLBACK_MODEL;
          const thinkingConfig = resolveThinkingConfig(activeModel, options.thinkingLevel);
          response = await this.ai.models.generateContent({
            model: activeModel,
            contents: buildGeminiContents({ ...options, messages }),
            config: {
              systemInstruction: systemParts.join('\n\n'),
              responseMimeType: 'application/json',
              ...(thinkingConfig ? { thinkingConfig } : {}),
              abortSignal: options.signal,
            },
          });
        } else {
          throw err;
        }
      }

      const rawText = response.text ?? '';
      const meta = response.usageMetadata;
      totalInput += meta?.promptTokenCount ?? this.countTokens(messages.map((m) => m.content).join('\n'));
      totalOutput += meta?.candidatesTokenCount ?? this.countTokens(rawText);

      try {
        const jsonCandidate = extractJsonString(rawText);
        const parsedJson = JSON.parse(jsonCandidate);
        const validated = zodSchema.safeParse(parsedJson);
        if (validated.success) {
          return {
            data: validated.data,
            usage: {
              inputTokens: totalInput,
              outputTokens: totalOutput,
              totalTokens: totalInput + totalOutput,
            },
            model: activeModel,
            provider: 'gemini',
            attempts: attempt,
          };
        }
        lastError = validated.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ');
      } catch (parseErr) {
        lastError = parseErr instanceof Error ? parseErr.message : 'Invalid JSON syntax';
      }

      if (attempt < 3) {
        messages.push({ role: 'assistant', content: rawText || '{}' });
        messages.push({
          role: 'user',
          content: `Your previous JSON failed schema validation with errors: ${lastError}. Return ONLY corrected valid JSON.`,
        });
      }
    }

    throw new Error(`Structured output validation failed after 3 attempts: ${lastError}`);
  }

  async embed(texts: string[], model: string): Promise<LLMEmbedResult> {
    if (texts.length === 0) {
      return { embeddings: [], model, dimension: 0, provider: 'gemini' };
    }

    const response = await this.ai.models.embedContent({
      model,
      contents: texts,
      config: {
        outputDimensionality: 768,
      },
    });

    const vectors = (response.embeddings ?? []).map((e) => e.values ?? []);
    const dimension = vectors[0]?.length ?? 0;

    return {
      embeddings: vectors,
      model,
      dimension,
      provider: 'gemini',
    };
  }
}
