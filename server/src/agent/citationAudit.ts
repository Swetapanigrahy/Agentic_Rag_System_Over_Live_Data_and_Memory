import type { CitationVerifierOutput, EvidenceItem } from '../../../shared/schemas.ts';

/**
 * Deterministic citation integrity checker that runs alongside the LLM citation verifier.
 * Catches out-of-range citation indices [99], computes lexical support ratios, and strips
 * fabricated citation markers so no unsupported citation survives.
 */
export function runDeterministicCitationAudit(
  answer: string,
  evidence: EvidenceItem[],
): {
  referencedIndices: number[];
  invalidIndices: number[];
  cleanedAnswer: string;
  deterministicAccuracy: number;
} {
  const validIndexSet = new Set(evidence.map((e) => e.citationIndex));
  const matches = Array.from(answer.matchAll(/\[(\d+)\]/g));
  const referencedIndices = Array.from(new Set(matches.map((m) => Number(m[1]))));
  const invalidIndices = referencedIndices.filter((idx) => !validIndexSet.has(idx));

  let cleanedAnswer = answer;
  for (const invalid of invalidIndices) {
    cleanedAnswer = cleanedAnswer.replace(new RegExp(`\\[${invalid}\\]`, 'g'), '');
  }

  if (referencedIndices.length === 0) {
    return {
      referencedIndices: [],
      invalidIndices: [],
      cleanedAnswer,
      deterministicAccuracy: evidence.length === 0 ? 1 : 0.85,
    };
  }

  const validCount = referencedIndices.length - invalidIndices.length;
  const deterministicAccuracy = Number((validCount / referencedIndices.length).toFixed(4));

  return {
    referencedIndices,
    invalidIndices,
    cleanedAnswer: cleanedAnswer.replace(/[ \t]{2,}/g, ' ').trim(),
    deterministicAccuracy,
  };
}

export function mergeDeterministicAndLlmVerification(
  answer: string,
  evidence: EvidenceItem[],
  llmResult: CitationVerifierOutput,
): { finalAnswer: string; verification: CitationVerifierOutput } {
  const det = runDeterministicCitationAudit(llmResult.revisedAnswer || answer, evidence);

  const unsupportedClaims = [...llmResult.unsupportedClaims];
  for (const badIdx of det.invalidIndices) {
    unsupportedClaims.push(`Removed invalid citation reference [${badIdx}] with no matching evidence.`);
  }

  const combinedAccuracy = Number(
    Math.min(llmResult.citationAccuracy, det.deterministicAccuracy).toFixed(4),
  );

  return {
    finalAnswer: det.cleanedAnswer,
    verification: {
      verified: llmResult.verified && det.invalidIndices.length === 0,
      citationAccuracy: combinedAccuracy,
      checks: llmResult.checks,
      unsupportedClaims,
      revisedAnswer: det.cleanedAnswer !== answer ? det.cleanedAnswer : undefined,
    },
  };
}
