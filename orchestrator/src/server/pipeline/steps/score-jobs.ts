import { logger } from "@infra/logger";
import * as jobsRepo from "@server/repositories/jobs";
import * as settingsRepo from "@server/repositories/settings";
import {
  LlmNotConfiguredError,
  scoreJobSuitability,
} from "@server/services/scorer";
import * as visaSponsors from "@server/services/visa-sponsors/index";
import { asyncPool } from "@server/utils/async-pool";
import type { Job } from "@shared/types";
import { progressHelpers, updateProgress } from "../progress";
import type { ScoredJob } from "./types";

const SCORING_CONCURRENCY = 4;

export async function scoreJobsStep(args: {
  profile: Record<string, unknown>;
  scoringInstructions?: string;
  visaSponsorCountryKey?: string | null;
  shouldCancel?: () => boolean;
}): Promise<{ unprocessedJobs: Job[]; scoredJobs: ScoredJob[] }> {
  logger.info("Running scoring step");
  const unprocessedJobs = await jobsRepo.getUnscoredDiscoveredJobs();

  // Check if auto-skip threshold is configured
  const autoSkipThresholdRaw = await settingsRepo.getSetting(
    "autoSkipScoreThreshold",
  );
  const autoSkipThreshold = autoSkipThresholdRaw
    ? parseInt(autoSkipThresholdRaw, 10)
    : null;

  updateProgress({
    step: "scoring",
    jobsDiscovered: unprocessedJobs.length,
    jobsScored: 0,
    jobsExceptional: 0,
    jobsProcessed: 0,
    totalToProcess: 0,
    currentJob: undefined,
  });

  const scoredJobs: ScoredJob[] = [];
  let completed = 0;
  let exceptional = 0;
  const scoringInstructions = args.scoringInstructions?.trim();

  await asyncPool({
    items: unprocessedJobs,
    concurrency: SCORING_CONCURRENCY,
    shouldStop: args.shouldCancel,
    task: async (job) => {
      if (args.shouldCancel?.()) return;

      const hasCachedScore =
        typeof job.suitabilityScore === "number" &&
        !Number.isNaN(job.suitabilityScore);

      if (hasCachedScore) {
        if ((job.suitabilityScore as number) > 90) exceptional += 1;
        completed += 1;
        progressHelpers.scoringJob(
          completed,
          unprocessedJobs.length,
          {
            id: job.id,
            title: `${job.title} (cached)`,
            employer: job.employer,
          },
          exceptional,
        );
        scoredJobs.push({
          ...job,
          suitabilityScore: job.suitabilityScore as number,
          suitabilityReason: job.suitabilityReason ?? "",
        });
        return;
      }

      try {
        const scoringResultPromise = scoringInstructions
          ? scoreJobSuitability(job, args.profile, { scoringInstructions })
          : scoreJobSuitability(job, args.profile);
        const {
          score,
          reason,
          jobBrief,
          jobUpdates = {},
        } = await scoringResultPromise;
        if (args.shouldCancel?.()) return;

        let sponsorMatchScore = 0;
        let sponsorMatchNames: string | undefined;

        if (job.employer) {
          const sponsorResults = await visaSponsors.searchSponsors(
            job.employer,
            {
              limit: 10,
              minScore: 50,
              countryKey: args.visaSponsorCountryKey ?? undefined,
            },
          );

          const summary =
            visaSponsors.calculateSponsorMatchSummary(sponsorResults);
          sponsorMatchScore = summary.sponsorMatchScore;
          sponsorMatchNames = summary.sponsorMatchNames ?? undefined;
        }

        // Check if job should be auto-skipped based on score threshold
        const shouldAutoSkip =
          job.status !== "applied" &&
          score !== null &&
          autoSkipThreshold !== null &&
          !Number.isNaN(autoSkipThreshold) &&
          score < autoSkipThreshold;

        await jobsRepo.updateJob(job.id, {
          ...jobUpdates,
          suitabilityScore: score,
          suitabilityReason: reason,
          jobBrief,
          sponsorMatchScore,
          sponsorMatchNames,
          ...(shouldAutoSkip ? { status: "skipped" } : {}),
        });

        if (shouldAutoSkip) {
          logger.info("Auto-skipped job due to low score", {
            jobId: job.id,
            title: job.title,
            score,
            threshold: autoSkipThreshold,
          });
        }

        if (score !== null && score > 90) exceptional += 1;
        completed += 1;
        progressHelpers.scoringJob(
          completed,
          unprocessedJobs.length,
          {
            id: job.id,
            title: job.title,
            employer: job.employer,
          },
          exceptional,
        );
        scoredJobs.push({
          ...job,
          ...jobUpdates,
          suitabilityScore: score,
          suitabilityReason: reason,
        });
      } catch (error) {
        if (error instanceof LlmNotConfiguredError) {
          // Genuine total-configuration failure (missing LLM API key, or
          // n8n selected with no webhook URL configured) — not a per-job
          // transient issue. Re-throw so it propagates out of the
          // asyncPool batch and reaches orchestrator.ts's pause/resume
          // loop, which pauses the pipeline with a clear
          // "configuration required" message instead of silently
          // skipping every job forever.
          throw error;
        }

        logger.warn(
          "Scoring failed for job — skipping, will retry next pipeline run",
          {
            jobId: job.id,
            title: job.title,
            error: error instanceof Error ? error.message : String(error),
          },
        );
        // Deliberately no jobsRepo.updateJob call: the job keeps
        // status="discovered" and suitabilityScore=null, so
        // jobsRepo.getUnscoredDiscoveredJobs() naturally re-selects it on
        // the next pipeline run. `completed`/`exceptional` counters are
        // intentionally NOT incremented for a failed job.
      }
    },
  });

  progressHelpers.scoringComplete(scoredJobs.length);
  logger.info("Scoring step completed", {
    scoredJobs: scoredJobs.length,
    concurrency: SCORING_CONCURRENCY,
  });

  return { unprocessedJobs, scoredJobs };
}
