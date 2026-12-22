import 'dotenv/config';
import { connectDatabase, disconnectDatabase } from '../server/src/db/connect.ts';
import { EvalCaseModel, UserModel } from '../server/src/db/models.ts';
import { executeEvalSuite } from '../server/src/evals/evalService.ts';

/**
 * CI-runnable evaluation script.
 * Runs all EvalCases for the configured EVAL_USER_EMAIL against the real agent
 * and enforces minimum citation accuracy and groundedness thresholds.
 */
async function main() {
  const targetEmail = process.env.EVAL_USER_EMAIL?.trim().toLowerCase();
  const minCitationAccuracy = Number(process.env.EVAL_MIN_CITATION_ACCURACY || 0.9);
  const minGroundedness = Number(process.env.EVAL_MIN_GROUNDEDNESS || 0.8);

  if (!targetEmail) {
    console.error(
      '[eval:ci] Set EVAL_USER_EMAIL to a user account with connected live workspace EvalCases.'
    );
    process.exit(1);
  }

  await connectDatabase();
  try {
    const user = await UserModel.findOne({ email: targetEmail }).lean();
    if (!user) {
      console.error(`[eval:ci] No user found for email ${targetEmail}`);
      process.exit(1);
    }

    const casesCount = await EvalCaseModel.countDocuments({ userId: user._id });
    if (casesCount === 0) {
      console.error(
        `[eval:ci] User ${targetEmail} has 0 EvalCases. Generate or add workspace golden cases in /evals first.`
      );
      process.exit(1);
    }

    console.log(`[eval:ci] Running ${casesCount} workspace eval cases for ${targetEmail}...`);
    const summary = await executeEvalSuite(String(user._id));

    console.log(
      JSON.stringify(
        {
          suiteRunId: String(summary._id),
          totalCases: summary.totalCases,
          passedCases: summary.passedCases,
          avgCitationAccuracy: summary.avgCitationAccuracy,
          avgGroundedness: summary.avgGroundedness,
          avgToolEfficiency: summary.avgToolEfficiency,
          latencyP50Ms: summary.latencyP50Ms,
          latencyP95Ms: summary.latencyP95Ms,
          avgCostUsd: summary.avgCostUsd,
        },
        null,
        2
      )
    );

    const failedCitation = summary.avgCitationAccuracy < minCitationAccuracy;
    const failedGroundedness = summary.avgGroundedness < minGroundedness;

    if (failedCitation || failedGroundedness) {
      console.error(
        `[eval:ci] FAILED thresholds: citationAccuracy=${summary.avgCitationAccuracy} (min ${minCitationAccuracy}), groundedness=${summary.avgGroundedness} (min ${minGroundedness})`
      );
      process.exit(1);
    }

    console.log('[eval:ci] PASSED all evaluation thresholds.');
  } finally {
    await disconnectDatabase();
  }
}

main().catch((err) => {
  console.error('[eval:ci] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
