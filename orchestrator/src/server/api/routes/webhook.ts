import { badRequest, forbidden, toAppError, unauthorized } from "@infra/errors";
import { fail, ok, okWithMeta } from "@infra/http";
import { logger } from "@infra/logger";
import { runWithRequestContext } from "@infra/request-context";
import { getJobOpsAppConfig } from "@server/config/app-mode";
import { isDemoMode } from "@server/config/demo";
import { runPipeline } from "@server/pipeline/index";
import { simulatePipelineRun } from "@server/services/demo-simulator";
import {
  rejectN8nScoringCallback,
  resolveN8nScoringCallback,
} from "@server/services/n8n-scoring";
import type { JobBrief } from "@shared/types";
import { type Request, type Response, Router } from "express";
import { z } from "zod";

export const webhookRouter = Router();

/**
 * POST /api/webhook/trigger - Webhook endpoint for n8n to trigger the pipeline
 */
webhookRouter.post("/trigger", async (req: Request, res: Response) => {
  const authHeader = req.headers.authorization;
  const expectedToken = process.env.WEBHOOK_SECRET;

  if (expectedToken && authHeader !== `Bearer ${expectedToken}`) {
    return fail(res, unauthorized());
  }

  try {
    if (isDemoMode()) {
      const simulated = await simulatePipelineRun();
      return okWithMeta(
        res,
        {
          message: "Pipeline trigger simulated in demo mode",
          triggeredAt: new Date().toISOString(),
          runId: simulated.runId,
        },
        { simulated: true },
      );
    }

    if (getJobOpsAppConfig().appMode === "hosted") {
      return fail(
        res,
        forbidden("Webhook pipeline trigger is unavailable in hosted mode."),
      );
    }

    // Start pipeline in background
    runWithRequestContext({}, () => {
      runPipeline().catch((error) => {
        logger.error("Webhook-triggered pipeline run failed", error);
      });
    });

    ok(res, {
      message: "Pipeline triggered",
      triggeredAt: new Date().toISOString(),
    });
  } catch (error) {
    fail(res, toAppError(error));
  }
});

const scoringCallbackSchema = z
  .object({
    jobId: z.string().min(1),
    score: z.number().min(0).max(100).optional(),
    reason: z.string().optional(),
    jobBrief: z.record(z.unknown()).optional(), // shape validated downstream by scorer.ts's existing tail logic
    error: z.string().optional(),
  })
  .refine((v) => v.error !== undefined || v.score !== undefined, {
    message: "payload must include either 'score' or 'error'",
  });

/**
 * POST /api/webhook/scoring-callback - n8n posts scoring results back here
 */
webhookRouter.post(
  "/scoring-callback",
  async (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    const expectedToken = process.env.WEBHOOK_SECRET;

    if (expectedToken && authHeader !== `Bearer ${expectedToken}`) {
      return fail(res, unauthorized());
    }

    const parsed = scoringCallbackSchema.safeParse(req.body);
    if (!parsed.success) {
      return fail(res, badRequest("Invalid scoring callback payload"));
    }

    const { jobId, error, score, reason, jobBrief } = parsed.data;
    const matched = error
      ? rejectN8nScoringCallback(jobId, error)
      : resolveN8nScoringCallback(jobId, {
          score: score ?? 0,
          reason: reason ?? "",
          jobBrief: jobBrief as JobBrief | undefined,
        });

    if (!matched) {
      logger.warn("Scoring callback for unknown/expired job", { jobId });
    }

    ok(res, { received: true, matched });
  },
);
