import crypto from 'node:crypto';
import type { LLMProvider } from './types.ts';

export function hashEmbeddingText(text: string, model: string): string {
  return crypto
    .createHash('sha256')
    .update(`${model}::${text.trim().replace(/\s+/g, ' ')}`, 'utf8')
    .digest('hex');
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  if (a.length !== b.length) {
    throw new Error(
      `Refusing to compare embeddings of mismatched dimensions (${a.length} vs ${b.length}). Never mix embedding models.`,
    );
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

export function assertMatchingEmbeddingModel(expectedModel: string, storedModel: string): void {
  if (expectedModel !== storedModel) {
    throw new Error(
      `Embedding model mismatch: expected "${expectedModel}" but encountered "${storedModel}". Re-index before mixing models.`,
    );
  }
}

interface CacheEntry {
  vector: number[];
  model: string;
  dimension: number;
}

export class EmbeddingService {
  private readonly cache = new Map<string, CacheEntry>();
  private readonly maxCacheSize: number;
  private readonly batchSize: number;

  constructor(maxCacheSize = 2000, batchSize = 32) {
    this.maxCacheSize = maxCacheSize;
    this.batchSize = batchSize;
  }

  private getCached(hash: string): CacheEntry | undefined {
    const found = this.cache.get(hash);
    if (!found) return undefined;
    // Refresh LRU order
    this.cache.delete(hash);
    this.cache.set(hash, found);
    return found;
  }

  private setCached(hash: string, entry: CacheEntry): void {
    if (this.cache.size >= this.maxCacheSize) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(hash, entry);
  }

  async embedBatch(
    provider: LLMProvider,
    model: string,
    texts: string[],
  ): Promise<Array<{ vector: number[]; contentHash: string; model: string; dimension: number }>> {
    const results: Array<{ vector: number[]; contentHash: string; model: string; dimension: number }> =
      new Array(texts.length);

    const missingIndices: number[] = [];
    const missingTexts: string[] = [];
    const missingHashes: string[] = [];

    for (let i = 0; i < texts.length; i++) {
      const hash = hashEmbeddingText(texts[i], model);
      const cached = this.getCached(hash);
      if (cached && cached.model === model) {
        results[i] = {
          vector: cached.vector,
          contentHash: hash,
          model: cached.model,
          dimension: cached.dimension,
        };
      } else {
        missingIndices.push(i);
        missingTexts.push(texts[i]);
        missingHashes.push(hash);
      }
    }

    for (let offset = 0; offset < missingTexts.length; offset += this.batchSize) {
      const sliceTexts = missingTexts.slice(offset, offset + this.batchSize);
      const embedRes = await provider.embed(sliceTexts, model);

      for (let j = 0; j < sliceTexts.length; j++) {
        const idx = missingIndices[offset + j];
        const hash = missingHashes[offset + j];
        const vector = embedRes.embeddings[j] ?? [];
        const entry: CacheEntry = {
          vector,
          model: embedRes.model,
          dimension: vector.length,
        };
        this.setCached(hash, entry);
        results[idx] = {
          vector,
          contentHash: hash,
          model: entry.model,
          dimension: entry.dimension,
        };
      }
    }

    return results;
  }
}

export const sharedEmbeddingService = new EmbeddingService();
