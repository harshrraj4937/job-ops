import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, stopServer } from "./test-utils";

vi.mock("@server/services/n8n-scoring", () => ({
  resolveN8nScoringCallback: vi.fn(),
  rejectN8nScoringCallback: vi.fn(),
}));

describe.sequential("Webhook API routes", () => {
  let server: Server;
  let baseUrl: string;
  let closeDb: () => void;
  let tempDir: string;

  beforeEach(async () => {
    ({ server, baseUrl, closeDb, tempDir } = await startServer({
      env: { WEBHOOK_SECRET: "secret" },
    }));
  });

  afterEach(async () => {
    await stopServer({ server, closeDb, tempDir });
  });

  it("rejects invalid webhook credentials and accepts valid ones", async () => {
    const badRes = await fetch(`${baseUrl}/api/webhook/trigger`, {
      method: "POST",
      headers: { "x-request-id": "req-webhook-bad" },
    });
    const badBody = await badRes.json();
    expect(badRes.status).toBe(401);
    expect(badRes.headers.get("x-request-id")).toBe("req-webhook-bad");
    expect(badBody.ok).toBe(false);
    expect(badBody.error.code).toBe("UNAUTHORIZED");
    expect(badBody.meta.requestId).toBe("req-webhook-bad");

    const goodRes = await fetch(`${baseUrl}/api/webhook/trigger`, {
      method: "POST",
      headers: {
        Authorization: "Bearer secret",
        "x-request-id": "req-webhook-good",
      },
    });
    const goodBody = await goodRes.json();
    expect(goodBody.ok).toBe(true);
    expect(goodBody.data.message).toBe("Pipeline triggered");
    expect(goodRes.headers.get("x-request-id")).toBe("req-webhook-good");
    expect(goodBody.meta.requestId).toBe("req-webhook-good");
  });

  it("enforces webhook auth in demo mode when a secret is configured", async () => {
    const demoServer = await startServer({
      env: {
        DEMO_MODE: "true",
        WEBHOOK_SECRET: "secret",
      },
    });

    try {
      const unauthorizedRes = await fetch(
        `${demoServer.baseUrl}/api/webhook/trigger`,
        {
          method: "POST",
        },
      );
      expect(unauthorizedRes.status).toBe(401);

      const authorizedRes = await fetch(
        `${demoServer.baseUrl}/api/webhook/trigger`,
        {
          method: "POST",
          headers: { Authorization: "Bearer secret" },
        },
      );
      expect(authorizedRes.status).toBe(200);
      const authorizedBody = await authorizedRes.json();
      expect(authorizedBody.ok).toBe(true);
      expect(authorizedBody.meta.simulated).toBe(true);
    } finally {
      await stopServer(demoServer);
    }
  });

  it("rejects secret-only pipeline triggers in hosted mode", async () => {
    const hostedServer = await startServer({
      env: {
        JOBOPS_APP_MODE: "hosted",
        JOBOPS_HOSTED_TENANT_ID: "tenant_default",
        WEBHOOK_SECRET: "secret",
      },
    });

    try {
      const res = await fetch(`${hostedServer.baseUrl}/api/webhook/trigger`, {
        method: "POST",
        headers: { Authorization: "Bearer secret" },
      });
      const body = await res.json();

      expect(res.status).toBe(403);
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe("FORBIDDEN");
      expect(body.error.message).toContain("unavailable in hosted mode");
    } finally {
      await stopServer(hostedServer);
    }
  });

  describe("POST /api/webhook/scoring-callback", () => {
    it("rejects invalid webhook credentials", async () => {
      const res = await fetch(`${baseUrl}/api/webhook/scoring-callback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: "job-1", score: 80, reason: "Good fit" }),
      });
      const body = await res.json();

      expect(res.status).toBe(401);
      expect(body.ok).toBe(false);
      expect(body.error.code).toBe("UNAUTHORIZED");
    });

    it("returns 400 on a malformed payload missing jobId", async () => {
      const res = await fetch(`${baseUrl}/api/webhook/scoring-callback`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer secret",
        },
        body: JSON.stringify({ score: 80, reason: "Good fit" }),
      });
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.ok).toBe(false);
    });

    it("returns 400 on a payload with neither score nor error", async () => {
      const { resolveN8nScoringCallback, rejectN8nScoringCallback } =
        await import("@server/services/n8n-scoring");

      const res = await fetch(`${baseUrl}/api/webhook/scoring-callback`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer secret",
        },
        body: JSON.stringify({ jobId: "job-1" }),
      });
      const body = await res.json();

      expect(res.status).toBe(400);
      expect(body.ok).toBe(false);
      // Must not silently resolve with a fabricated score: 0, nor reject —
      // the payload is rejected as malformed before either code path runs.
      expect(vi.mocked(resolveN8nScoringCallback)).not.toHaveBeenCalled();
      expect(vi.mocked(rejectN8nScoringCallback)).not.toHaveBeenCalled();
    });

    it("resolves a valid success payload and reports matched: true when a pending request exists", async () => {
      const { resolveN8nScoringCallback } = await import(
        "@server/services/n8n-scoring"
      );
      vi.mocked(resolveN8nScoringCallback).mockReturnValue(true);

      const res = await fetch(`${baseUrl}/api/webhook/scoring-callback`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer secret",
        },
        body: JSON.stringify({
          jobId: "job-1",
          score: 80,
          reason: "Good fit",
          jobBrief: { summary: "A great role" },
        }),
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data).toEqual({ received: true, matched: true });
      expect(vi.mocked(resolveN8nScoringCallback)).toHaveBeenCalledWith(
        "job-1",
        {
          score: 80,
          reason: "Good fit",
          jobBrief: { summary: "A great role" },
        },
      );
    });

    it("reports matched: false (still 200) for an unknown jobId", async () => {
      const { resolveN8nScoringCallback } = await import(
        "@server/services/n8n-scoring"
      );
      vi.mocked(resolveN8nScoringCallback).mockReturnValue(false);

      const res = await fetch(`${baseUrl}/api/webhook/scoring-callback`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer secret",
        },
        body: JSON.stringify({ jobId: "unknown-job", score: 10, reason: "n/a" }),
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data).toEqual({ received: true, matched: false });
    });

    it("routes a valid error payload to rejectN8nScoringCallback", async () => {
      const { rejectN8nScoringCallback } = await import(
        "@server/services/n8n-scoring"
      );
      vi.mocked(rejectN8nScoringCallback).mockReturnValue(true);

      const res = await fetch(`${baseUrl}/api/webhook/scoring-callback`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer secret",
        },
        body: JSON.stringify({
          jobId: "job-2",
          error: "n8n workflow failed",
        }),
      });
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data).toEqual({ received: true, matched: true });
      expect(vi.mocked(rejectN8nScoringCallback)).toHaveBeenCalledWith(
        "job-2",
        "n8n workflow failed",
      );
    });

    it("is reachable without a session/JWT when WEBHOOK_SECRET is set (allowlisted)", async () => {
      const noBypassServer = await startServer({
        env: { WEBHOOK_SECRET: "secret", JOBOPS_TEST_AUTH_BYPASS: "0" },
      });
      try {
        const { resolveN8nScoringCallback } = await import(
          "@server/services/n8n-scoring"
        );
        vi.mocked(resolveN8nScoringCallback).mockReturnValue(false);

        const res = await fetch(
          `${noBypassServer.baseUrl}/api/webhook/scoring-callback`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer secret",
            },
            body: JSON.stringify({ jobId: "job-3", score: 5, reason: "x" }),
          },
        );

        expect(res.status).toBe(200);
      } finally {
        await stopServer(noBypassServer);
      }
    });

    it("is NOT publicly reachable when WEBHOOK_SECRET is unset (falls through to requiring session auth)", async () => {
      const noSecretServer = await startServer({
        env: { JOBOPS_TEST_AUTH_BYPASS: "0" },
      });
      try {
        const res = await fetch(
          `${noSecretServer.baseUrl}/api/webhook/scoring-callback`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ jobId: "job-4", score: 5, reason: "x" }),
          },
        );

        expect(res.status).toBe(401);
      } finally {
        await stopServer(noSecretServer);
      }
    });
  });
});
