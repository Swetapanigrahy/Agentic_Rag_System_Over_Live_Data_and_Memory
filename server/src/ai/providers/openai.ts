import type { z } from 'zod';
import type {
  LLMCallOptions,
  LLMChatResult,
  LLMEmbedResult,
  LLMProvider,
  LLMStreamChunk,
  LLMStructuredResult,
} from '../types.ts';

const OPENAI_API_BASE = 'https://api.openai.com/v1';

export class OpenAILLMProvider implements LLMProvider {
  readonly name = 'openai' as const;
  private readonly apiKey: string;

  constructor(apiKey: string) {
    if (!apiKey || apiKey.startsWith('MY_')) {
      throw new Error('OPENAI_API_KEY is missing or unconfigured.');
    }
    this.apiKey = apiKey;
  }

  countTokens(text: string): number {
    return Math.max(1, Math.ceil(text.length / 4));
  }

  private buildMessages(options: LLMCallOptions) {
    const msgs: Array<{ role: string; content: string }> = [];
    if (options.systemInstruction) {
      msgs.push({ role: 'system', content: options.systemInstruction });
    }
    for (const m of options.messages) {
      msgs.push({ role: m.role, content: m.content });
    }
    return msgs;
  }

  async chat(options: LLMCallOptions): Promise<LLMChatResult> {
    const res = await fetch(`${OPENAI_API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: options.model,
        messages: this.buildMessages(options),
        max_tokens: options.maxOutputTokens,
      }),
      signal: options.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`OpenAI chat error (${res.status}): ${errText.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    };
    const text = data.choices?.[0]?.message?.content ?? '';
    const inputTokens = data.usage?.prompt_tokens ?? this.countTokens(JSON.stringify(options.messages));
    const outputTokens = data.usage?.completion_tokens ?? this.countTokens(text);

    return {
      text,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: data.usage?.total_tokens ?? inputTokens + outputTokens,
      },
      model: options.model,
      provider: 'openai',
    };
  }

  async *stream(options: LLMCallOptions): AsyncGenerator<LLMStreamChunk, LLMChatResult, void> {
    const res = await fetch(`${OPENAI_API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: options.model,
        messages: this.buildMessages(options),
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: options.signal,
    });

    if (!res.ok || !res.body) {
      const errText = await res.text();
      throw new Error(`OpenAI stream error (${res.status}): ${errText.slice(0, 300)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) continue;
        const payload = trimmed.slice(6);
        if (payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload) as {
            choices?: Array<{ delta?: { content?: string } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
          };
          const delta = parsed.choices?.[0]?.delta?.content;
          if (delta) {
            fullText += delta;
            yield { text: delta };
          }
          if (parsed.usage) {
            usage = {
              inputTokens: parsed.usage.prompt_tokens ?? 0,
              outputTokens: parsed.usage.completion_tokens ?? 0,
              totalTokens: parsed.usage.total_tokens ?? 0,
            };
          }
        } catch {
          // ignore partial SSE chunk
        }
      }
    }

    if (usage.totalTokens === 0) {
      usage.inputTokens = this.countTokens(JSON.stringify(options.messages));
      usage.outputTokens = this.countTokens(fullText);
      usage.totalTokens = usage.inputTokens + usage.outputTokens;
    }

    return { text: fullText, usage, model: options.model, provider: 'openai' };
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
      const res = await fetch(`${OPENAI_API_BASE}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: options.model,
          response_format: { type: 'json_object' },
          messages: this.buildMessages({
            ...options,
            systemInstruction: `${options.systemInstruction ?? ''}\nReturn ONLY valid JSON matching:\n${schemaHint}`,
            messages,
          }),
        }),
        signal: options.signal,
      });

      if (!res.ok) {
        throw new Error(`OpenAI structured error (${res.status}): ${(await res.text()).slice(0, 300)}`);
      }
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const rawText = data.choices?.[0]?.message?.content ?? '';
      totalInput += data.usage?.prompt_tokens ?? this.countTokens(JSON.stringify(messages));
      totalOutput += data.usage?.completion_tokens ?? this.countTokens(rawText);

      try {
        const parsed = zodSchema.safeParse(JSON.parse(rawText));
        if (parsed.success) {
          return {
            data: parsed.data,
            usage: {
              inputTokens: totalInput,
              outputTokens: totalOutput,
              totalTokens: totalInput + totalOutput,
            },
            model: options.model,
            provider: 'openai',
            attempts: attempt,
          };
        }
        lastError = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Invalid JSON';
      }

      if (attempt < 3) {
        messages.push({ role: 'assistant', content: rawText });
        messages.push({
          role: 'user',
          content: `JSON validation failed (${lastError}). Fix and return ONLY valid JSON.`,
        });
      }
    }

    throw new Error(`OpenAI structured output failed after 3 attempts: ${lastError}`);
  }

  async embed(texts: string[], model: string): Promise<LLMEmbedResult> {
    const res = await fetch(`${OPENAI_API_BASE}/embeddings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model, input: texts }),
    });
    if (!res.ok) {
      throw new Error(`OpenAI embeddings error (${res.status})`);
    }
    const data = (await res.json()) as { data?: Array<{ embedding: number[] }> };
    const embeddings = (data.data ?? []).map((d) => d.embedding);
    return {
      embeddings,
      model,
      dimension: embeddings[0]?.length ?? 0,
      provider: 'openai',
    };
  }
}
