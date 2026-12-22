import { Types } from 'mongoose';
import type { MemoryType } from '../../../shared/schemas.ts';
import { MemoryModel, SessionModel, type IMemory } from '../db/models.ts';
import { getDatabaseStatus } from '../db/connect.ts';
import {
  cosineSimilarity,
  hashEmbeddingText,
  sharedEmbeddingService,
} from '../ai/embeddings.ts';
import type { ActiveAIRuntime } from '../ai/registry.ts';

// ============================================================================
// Pure Memory Decay, Ranking & Deduplication Math (Unit-Tested)
// ============================================================================

/**
 * Exponential time-decay with 30-day half-life. Pinned memories never decay below 1.0.
 */
export function computeTimeDecay(lastUsedAt: Date, pinned: boolean, now = new Date()): number {
  if (pinned) return 1.0;
  const elapsedDays = Math.max(0, (now.getTime() - lastUsedAt.getTime()) / (1000 * 60 * 60 * 24));
  const halfLifeDays = 30;
  const decay = Math.pow(0.5, elapsedDays / halfLifeDays);
  return Number(Math.max(0.1, Math.min(1.0, decay)).toFixed(4));
}

export function computeMemoryCompositeScore(params: {
  similarity: number;
  importance: number;
  decay: number;
  pinned: boolean;
  lexicalBoost?: number;
}): number {
  const pinBoost = params.pinned ? 0.12 : 0;
  const lex = params.lexicalBoost ?? 0;
  const raw =
    params.similarity * 0.58 +
    params.importance * 0.22 +
    params.decay * 0.12 +
    lex * 0.08 +
    pinBoost;
  return Number(Math.max(0, Math.min(1, raw)).toFixed(4));
}

export interface MemoryDedupeDecision {
  action: 'create' | 'dedupe_noop' | 'merge_conflict';
  matchedMemoryId?: string;
  similarity: number;
}

export function evaluateMemoryDedupeAndMerge(params: {
  candidateContent: string;
  candidateVector: number[];
  candidateEntities: string[];
  existing: Array<{
    id: string;
    content: string;
    embedding: number[];
    entities: string[];
    embeddingModel: string;
  }>;
  embeddingModel: string;
}): MemoryDedupeDecision {
  const normalizedCandidate = params.candidateContent.trim().toLowerCase();
  let bestSim = 0;
  let bestMatch: (typeof params.existing)[number] | undefined;

  for (const item of params.existing) {
    if (item.content.trim().toLowerCase() === normalizedCandidate) {
      return { action: 'dedupe_noop', matchedMemoryId: item.id, similarity: 1.0 };
    }
    if (
      item.embedding.length > 0 &&
      params.candidateVector.length > 0 &&
      item.embeddingModel === params.embeddingModel &&
      item.embedding.length === params.candidateVector.length
    ) {
      const sim = cosineSimilarity(params.candidateVector, item.embedding);
      if (sim > bestSim) {
        bestSim = sim;
        bestMatch = item;
      }
    }
  }

  if (bestMatch) {
    // Near-identical duplicate -> refresh recency/importance without duplicating
    if (bestSim >= 0.92) {
      return { action: 'dedupe_noop', matchedMemoryId: bestMatch.id, similarity: bestSim };
    }
    // High semantic overlap or shared topic entity with updated fact -> merge & keep old in history
    const sharedEntities = params.candidateEntities.filter((e) =>
      bestMatch.entities.some((existingE) => existingE.toLowerCase() === e.toLowerCase()),
    );
    if (bestSim >= 0.78 || (bestSim >= 0.65 && sharedEntities.length > 0)) {
      return { action: 'merge_conflict', matchedMemoryId: bestMatch.id, similarity: bestSim };
    }
  }

  return { action: 'create', similarity: bestSim };
}

// ============================================================================
// Long-Term Memory Retrieval & Writing (MongoDB + Atlas Vector Search)
// ============================================================================
export interface RetrievedMemoryItem {
  id: string;
  type: MemoryType;
  content: string;
  entities: string[];
  importance: number;
  pinned: boolean;
  decay: number;
  score: number;
  createdAt: string;
  lastUsedAt: string;
}

function lexicalOverlapScore(query: string, content: string, entities: string[]): number {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  if (tokens.length === 0) return 0;
  const haystack = `${content} ${entities.join(' ')}`.toLowerCase();
  const hits = tokens.filter((t) => haystack.includes(t)).length;
  return hits / tokens.length;
}

export async function retrieveRelevantMemories(params: {
  userId: string;
  query: string;
  aiRuntime: ActiveAIRuntime;
  limit?: number;
  typeFilter?: MemoryType;
}): Promise<RetrievedMemoryItem[]> {
  const limit = params.limit ?? 6;
  const userObjectId = new Types.ObjectId(params.userId);

  let queryVector: number[] = [];
  try {
    const [embedded] = await sharedEmbeddingService.embedBatch(
      params.aiRuntime.embeddingProvider,
      params.aiRuntime.embeddingModel,
      [params.query],
    );
    queryVector = embedded?.vector ?? [];
  } catch {
    // If embedding fails (e.g., provider temporarily rate-limited), fall back to lexical + importance ranking
    queryVector = [];
  }

  let candidates: IMemory[] = [];
  const dbStatus = getDatabaseStatus();

  if (dbStatus.atlasVectorSearchSupported && queryVector.length > 0) {
    try {
      const filter: Record<string, unknown> = {
        userId: userObjectId,
        embeddingModel: params.aiRuntime.embeddingModel,
      };
      if (params.typeFilter) filter.type = params.typeFilter;

      const vectorDocs = await MemoryModel.aggregate([
        {
          $vectorSearch: {
            index: 'memory_vector_index',
            path: 'embedding',
            queryVector,
            numCandidates: 60,
            limit: limit * 3,
            filter,
          },
        },
      ]);
      candidates = vectorDocs as IMemory[];
    } catch {
      candidates = [];
    }
  }

  if (candidates.length === 0) {
    const queryFilter: Record<string, unknown> = { userId: userObjectId };
    if (params.typeFilter) queryFilter.type = params.typeFilter;
    candidates = await MemoryModel.find(queryFilter)
      .sort({ pinned: -1, lastUsedAt: -1 })
      .limit(120)
      .exec();
  }

  const now = new Date();
  const scored = candidates
    .map((doc) => {
      const decay = computeTimeDecay(doc.lastUsedAt ?? doc.createdAt, doc.pinned, now);
      let similarity = 0;
      if (
        queryVector.length > 0 &&
        doc.embedding?.length === queryVector.length &&
        doc.embeddingModel === params.aiRuntime.embeddingModel
      ) {
        similarity = Math.max(0, cosineSimilarity(queryVector, doc.embedding));
      }
      const lex = lexicalOverlapScore(params.query, doc.content, doc.entities ?? []);
      const score = computeMemoryCompositeScore({
        similarity: queryVector.length > 0 ? similarity : lex,
        importance: doc.importance,
        decay,
        pinned: doc.pinned,
        lexicalBoost: lex,
      });

      return {
        doc,
        decay,
        score,
      };
    })
    .filter((entry) => entry.score >= 0.22 || entry.doc.pinned)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  // Touch lastUsedAt & persisted decay on retrieved memories
  await Promise.all(
    scored.map(({ doc, decay }) =>
      MemoryModel.updateOne(
        { _id: doc._id, userId: userObjectId },
        { $set: { lastUsedAt: now, decay } },
      ).exec(),
    ),
  );

  return scored.map(({ doc, decay, score }) => ({
    id: String(doc._id),
    type: doc.type,
    content: doc.content,
    entities: doc.entities ?? [],
    importance: doc.importance,
    pinned: doc.pinned,
    decay,
    score,
    createdAt: doc.createdAt.toISOString(),
    lastUsedAt: now.toISOString(),
  }));
}

export async function writeStructuredMemories(params: {
  userId: string;
  sessionId: string;
  runId: string;
  aiRuntime: ActiveAIRuntime;
  candidates: Array<{
    type: MemoryType;
    content: string;
    entities: string[];
    importance: number;
    supersedesTopic?: string;
  }>;
  sessionSummaryUpdate?: string;
}): Promise<{ createdIds: string[]; mergedIds: string[] }> {
  const userObjectId = new Types.ObjectId(params.userId);
  const createdIds: string[] = [];
  const mergedIds: string[] = [];

  if (params.sessionSummaryUpdate && params.sessionSummaryUpdate.trim().length > 0) {
    await SessionModel.updateOne(
      { _id: params.sessionId, userId: userObjectId },
      { $set: { rollingSummary: params.sessionSummaryUpdate.trim(), lastActiveAt: new Date() } },
    ).exec();
  }

  if (params.candidates.length === 0) {
    return { createdIds, mergedIds };
  }

  const existingDocs = await MemoryModel.find({ userId: userObjectId }).limit(200).exec();
  const existingPool = existingDocs.map((d) => ({
    id: String(d._id),
    content: d.content,
    embedding: d.embedding ?? [],
    entities: d.entities ?? [],
    embeddingModel: d.embeddingModel,
  }));

  let embeddedCandidates: Array<{ vector: number[]; contentHash: string; model: string; dimension: number }> = [];
  try {
    embeddedCandidates = await sharedEmbeddingService.embedBatch(
      params.aiRuntime.embeddingProvider,
      params.aiRuntime.embeddingModel,
      params.candidates.map((c) => c.content),
    );
  } catch {
    embeddedCandidates = params.candidates.map((c) => ({
      vector: [],
      contentHash: hashEmbeddingText(c.content, params.aiRuntime.embeddingModel),
      model: params.aiRuntime.embeddingModel,
      dimension: 0,
    }));
  }

  for (let i = 0; i < params.candidates.length; i++) {
    const candidate = params.candidates[i];
    const emb = embeddedCandidates[i];

    const decision = evaluateMemoryDedupeAndMerge({
      candidateContent: candidate.content,
      candidateVector: emb.vector,
      candidateEntities: candidate.entities,
      existing: existingPool,
      embeddingModel: emb.model,
    });

    if (decision.action === 'dedupe_noop' && decision.matchedMemoryId) {
      await MemoryModel.updateOne(
        { _id: decision.matchedMemoryId, userId: userObjectId },
        {
          $set: { lastUsedAt: new Date(), decay: 1.0 },
          $max: { importance: candidate.importance },
        },
      ).exec();
      continue;
    }

    if (decision.action === 'merge_conflict' && decision.matchedMemoryId) {
      const oldDoc = await MemoryModel.findOne({
        _id: decision.matchedMemoryId,
        userId: userObjectId,
      });
      if (oldDoc) {
        oldDoc.history.push({
          previousContent: oldDoc.content,
          replacedAt: new Date(),
          reason: candidate.supersedesTopic
            ? `Updated fact for topic "${candidate.supersedesTopic}"`
            : 'Superseded by newer fact (similarity merge)',
          sourceRunId: params.runId,
        });
        oldDoc.content = candidate.content;
        oldDoc.contentHash = emb.contentHash;
        if (emb.vector.length > 0) {
          oldDoc.embedding = emb.vector;
          oldDoc.embeddingModel = emb.model;
          oldDoc.embeddingDimension = emb.dimension;
        }
        oldDoc.entities = Array.from(new Set([...(oldDoc.entities ?? []), ...candidate.entities]));
        oldDoc.importance = Math.max(oldDoc.importance, candidate.importance);
        oldDoc.lastUsedAt = new Date();
        oldDoc.decay = 1.0;
        oldDoc.sourceRunId = new Types.ObjectId(params.runId);
        oldDoc.sourceSessionId = new Types.ObjectId(params.sessionId);
        await oldDoc.save();
        mergedIds.push(String(oldDoc._id));
        continue;
      }
    }

    const created = await MemoryModel.create({
      userId: userObjectId,
      type: candidate.type,
      content: candidate.content,
      contentHash: emb.contentHash,
      embedding: emb.vector,
      embeddingModel: emb.model,
      embeddingDimension: emb.dimension,
      entities: candidate.entities,
      importance: candidate.importance,
      pinned: false,
      decay: 1.0,
      history: [],
      sourceRunId: new Types.ObjectId(params.runId),
      sourceSessionId: new Types.ObjectId(params.sessionId),
      lastUsedAt: new Date(),
    });
    createdIds.push(String(created._id));
    existingPool.push({
      id: String(created._id),
      content: created.content,
      embedding: created.embedding,
      entities: created.entities,
      embeddingModel: created.embeddingModel,
    });
  }

  return { createdIds, mergedIds };
}
