import type { z } from 'zod';
import type {
  LLMCallOptions,
  LLMChatResult,
  LLMEmbedResult,
  LLMProvider,
  LLMStreamChunk,
  LLMStructuredResult,
} from '../types.ts';

const ANTHROPIC_API_BASE = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2023-06-01';

export class AnthropicLLMProvider implements LLMProvider {
  readonly name = 'anthropic' as const;
  private readonly apiKey: string;

  constructor(apiKey: string) {
    if (!apiKey || apiKey.startsWith('MY_')) {
      throw new Error('ANTHROPIC_API_KEY is missing or unconfigured.');
    }
    this.apiKey = apiKey;
  }

  countTokens(text: string): number {
    return Math.max(1, Math.ceil(text.length / 4));
  }

  private buildPayload(options: LLMCallOptions) {
    const system = [
      options.systemInstruction,
      ...options.messages.filter((m) => m.role === 'system').map((m) => m.content),
    ]
      .filter(Boolean)
      .join('\n\n');

    const messages = options.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role, content: m.content }));

    return {
      model: options.model,
      max_tokens: options.maxOutputTokens ?? 2048,
      system: system || undefined,
      messages,
    };
  }

  async chat(options: LLMCallOptions): Promise<LLMChatResult> {
    const res = await fetch(`${ANTHROPIC_API_BASE}/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': this.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(this.buildPayload(options)),
      signal: options.signal,
    });

    if (!res.ok) {
      throw new Error(`Anthropic chat error (${res.status}): ${(await res.text()).slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      content?: Array<{ type: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = (data.content ?? [])
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('');
    const inputTokens = data.usage?.input_tokens ?? this.countTokens(JSON.stringify(options.messages));
    const outputTokens = data.usage?.output_tokens ?? this.countTokens(text);

    return {
      text,
      usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
      model: options.model,
      provider: 'anthropic',
    };
  }

  async *stream(options: LLMCallOptions): AsyncGenerator<LLMStreamChunk, LLMChatResult, void> {
    const res = await fetch(`${ANTHROPIC_API_BASE}/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': this.apiKey,
        'anthropic-version': ANTHROPIC_VERSION,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ...this.buildPayload(options), stream: true }),
      signal: options.signal,
    });

    if (!res.ok || !res.body) {
      throw new Error(`Anthropic stream error (${res.status}): ${(await res.text()).slice(0, 300)}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let fullText = '';
    let inputTokens = 0;
    let outputTokens = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        if (!line.startsWith('data: ')) continue;
        try {
          const evt = JSON.parse(line.slice(6)) as {
            type?: string;
            delta?: { text?: string };
            message?: { usage?: { input_tokens?: number } };
            usage?: { output_tokens?: number };
          };
          if (evt.type === 'message_start' && evt.message?.usage?.input_tokens) {
            inputTokens = evt.message.usage.input_tokens;
          } else if (evt.type === 'content_block_delta' && evt.delta?.text) {
            fullText += evt.delta.text;
            yield { text: evt.delta.text };
          } else if (evt.type === 'message_delta' && evt.usage?.output_tokens) {
            outputTokens = evt.usage.output_tokens;
          }
        } catch {
          // ignore partial JSON line
        }
      }
    }

    if (inputTokens === 0) inputTokens = this.countTokens(JSON.stringify(options.messages));
    if (outputTokens === 0) outputTokens = this.countTokens(fullText);

    return {
      text: fullText,
      usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
      model: options.model,
      provider: 'anthropic',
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
      const res = await this.chat({
        ...options,
        systemInstruction: `${options.systemInstruction ?? ''}\nRespond ONLY with raw valid JSON matching:\n${schemaHint}`,
        messages,
      });
      totalInput += res.usage.inputTokens;
      totalOutput += res.usage.outputTokens;

      try {
        const trimmed = res.text.trim();
        const start = trimmed.indexOf('{');
        const end = trimmed.lastIndexOf('}');
        const candidate = start !== -1 && end > start ? trimmed.slice(start, end + 1) : trimmed;
        const parsed = zodSchema.safeParse(JSON.parse(candidate));
        if (parsed.success) {
          return {
            data: parsed.data,
            usage: { inputTokens: totalInput, outputTokens: totalOutput, totalTokens: totalInput + totalOutput },
            model: options.model,
            provider: 'anthropic',
            attempts: attempt,
          };
        }
        lastError = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      } catch (err) {
        lastError = err instanceof Error ? err.message : 'Invalid JSON';
      }

      if (attempt < 3) {
        messages.push({ role: 'assistant', content: res.text });
        messages.push({
          role: 'user',
          content: `Your JSON failed validation (${lastError}). Return ONLY corrected valid JSON.`,
        });
      }
    }

    throw new Error(`Anthropic structured output failed after 3 attempts: ${lastError}`);
  }

  async embed(): Promise<LLMEmbedResult> {
    throw new Error(
      'Anthropic does not provide a native embeddings endpoint. Configure GEMINI_API_KEY or OPENAI_API_KEY for embeddings.',
    );
  }
}
