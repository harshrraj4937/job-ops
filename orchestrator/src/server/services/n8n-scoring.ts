/**
 * Async trigger-and-await-callback mechanism that lets `scoreJobSuitability`
 * delegate scoring to an external n8n workflow without blocking on a
 * synchronous HTTP round trip.
 *
 * `triggerN8nScoring` POSTs the job/profile to the configured n8n webhook and
 * returns a promise that stays pending until the n8n workflow calls back into
 * this process via `resolveN8nScoringCallback` / `rejectN8nScoringCallback`
 * (invoked by the inbound webhook route), or until `timeoutMs` elapses.
 */

import { logger } from "@infra/logger";
import type { Job, JobBrief } from "@shared/types";
import { LlmNotConfiguredError, buildScoringJobPayload } from "./scorer";

type N8nScoreResult = { score: number; reason: string; jobBrief?: JobBrief };

type PendingN8nScoreRequest = {
  resolve: (value: N8nScoreResult) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

const pendingN8nScoreRequests = new Map<string, PendingN8nScoreRequest>();

export async function triggerN8nScoring(
  job: Job,
  sanitizedProfile: Record<string, unknown>,
  opts: { scoringInstructions: string; webhookUrl: string; timeoutMs: number },
): Promise<N8nScoreResult> {
  if (!opts.webhookUrl.trim()) {
    throw new LlmNotConfiguredError(
      "n8n scoring is enabled but n8nScoringWebhookUrl is not configured. Set it in Settings → Integrations.",
    );
  }

  if (pendingN8nScoreRequests.has(job.id)) {
    throw new Error(`Scoring already in progress for job ${job.id}`);
  }

  const resultPromise = new Promise<N8nScoreResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingN8nScoreRequests.delete(job.id);
      reject(
        new LlmNotConfiguredError(
          `n8n scoring timed out after ${opts.timeoutMs}ms for job ${job.id}`,
        ),
      );
    }, opts.timeoutMs);
    pendingN8nScoreRequests.set(job.id, { resolve, reject, timer });
  });

  try {
    const secret = process.env.WEBHOOK_SECRET;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (secret) headers.Authorization = `Bearer ${secret}`;

    const response = await fetch(opts.webhookUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jobId: job.id,
        job: buildScoringJobPayload(job),
        profile: sanitizedProfile,
        scoringInstructions: opts.scoringInstructions,
      }),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `n8n webhook trigger failed: ${response.status} ${text.slice(0, 200)}`,
      );
    }
  } catch (error) {
    const pending = pendingN8nScoreRequests.get(job.id);
    if (pending) {
      clearTimeout(pending.timer);
      pendingN8nScoreRequests.delete(job.id);
    }
    logger.warn("Failed to trigger n8n scoring", { jobId: job.id, error });
    throw new LlmNotConfiguredError(
      `Failed to trigger n8n scoring: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return resultPromise;
}

export function resolveN8nScoringCallback(
  jobId: string,
  payload: N8nScoreResult,
): boolean {
  const pending = pendingN8nScoreRequests.get(jobId);
  if (!pending) return false;
  clearTimeout(pending.timer);
  pendingN8nScoreRequests.delete(jobId);
  pending.resolve(payload);
  return true;
}

export function rejectN8nScoringCallback(jobId: string, error: string): boolean {
  const pending = pendingN8nScoreRequests.get(jobId);
  if (!pending) return false;
  clearTimeout(pending.timer);
  pendingN8nScoreRequests.delete(jobId);
  pending.reject(new Error(error));
  return true;
}
