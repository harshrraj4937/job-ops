import { createJob } from "@shared/testing/factories";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// n8n-scoring.ts imports LlmNotConfiguredError/buildScoringJobPayload from
// "./scorer", which at module scope pulls in settings/repositories code that
// opens a real sqlite database. Mock those out (same modules scorer.test.ts
// mocks) so importing scorer.ts here stays side-effect free.
vi.mock("./settings", () => ({ getEffectiveSettings: vi.fn() }));
vi.mock("../repositories/settings", () => ({
  getSetting: vi.fn(),
  getAllSettings: vi.fn(),
}));
vi.mock("./modelSelection", () => ({
  resolveLlmModel: vi.fn(),
  createConfiguredLlmService: vi.fn(),
}));

import { LlmNotConfiguredError } from "./scorer";

const globalFetch = global.fetch;

const baseOpts = {
  scoringInstructions: "Focus on remote-friendly roles.",
  webhookUrl: "https://n8n.example.com/webhook/score",
  timeoutMs: 120_000,
};

describe("n8n-scoring", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    global.fetch = vi.fn();
  });

  afterEach(() => {
    vi.useRealTimers();
    global.fetch = globalFetch;
    vi.restoreAllMocks();
  });

  it("resolves the returned promise and clears the pending entry on a successful callback", async () => {
    const { triggerN8nScoring, resolveN8nScoringCallback } = await import(
      "./n8n-scoring"
    );
    vi.mocked(global.fetch).mockResolvedValue({ ok: true } as Response);

    const job = createJob({ id: "job-success" });
    const resultPromise = triggerN8nScoring(job, { basics: {} }, baseOpts);

    // Let the fetch microtask resolve before we deliver the callback.
    await vi.advanceTimersByTimeAsync(0);

    const resolved = resolveN8nScoringCallback("job-success", {
      score: 87,
      reason: "Strong match",
    });
    expect(resolved).toBe(true);

    await expect(resultPromise).resolves.toEqual({
      score: 87,
      reason: "Strong match",
    });

    // No memory leak: resolving the same jobId again must be a no-op returning false.
    expect(
      resolveN8nScoringCallback("job-success", { score: 1, reason: "x" }),
    ).toBe(false);
    // No leaked timeout timer left behind.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects the returned promise on rejectN8nScoringCallback", async () => {
    const { triggerN8nScoring, rejectN8nScoringCallback } = await import(
      "./n8n-scoring"
    );
    vi.mocked(global.fetch).mockResolvedValue({ ok: true } as Response);

    const job = createJob({ id: "job-rejected" });
    const resultPromise = triggerN8nScoring(job, { basics: {} }, baseOpts);
    resultPromise.catch(() => {}); // avoid unhandled-rejection noise before assertion

    await vi.advanceTimersByTimeAsync(0);

    const rejected = rejectN8nScoringCallback(
      "job-rejected",
      "n8n workflow reported an error",
    );
    expect(rejected).toBe(true);

    await expect(resultPromise).rejects.toThrow(
      "n8n workflow reported an error",
    );

    // Map entry must be cleaned up: a second reject call is a no-op.
    expect(rejectN8nScoringCallback("job-rejected", "again")).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("returns false without throwing when resolving an unknown jobId", async () => {
    const { resolveN8nScoringCallback } = await import("./n8n-scoring");
    expect(() =>
      resolveN8nScoringCallback("no-such-job", { score: 1, reason: "x" }),
    ).not.toThrow();
    expect(resolveN8nScoringCallback("no-such-job", { score: 1, reason: "x" })).toBe(
      false,
    );
  });

  it("returns false without throwing when rejecting an unknown jobId", async () => {
    const { rejectN8nScoringCallback } = await import("./n8n-scoring");
    expect(() => rejectN8nScoringCallback("no-such-job", "boom")).not.toThrow();
    expect(rejectN8nScoringCallback("no-such-job", "boom")).toBe(false);
  });

  it("rejects immediately without touching the existing pending entry when a job is already pending", async () => {
    const { triggerN8nScoring, resolveN8nScoringCallback } = await import(
      "./n8n-scoring"
    );
    vi.mocked(global.fetch).mockResolvedValue({ ok: true } as Response);

    const job = createJob({ id: "job-duplicate" });
    const first = triggerN8nScoring(job, { basics: {} }, baseOpts);
    await vi.advanceTimersByTimeAsync(0);

    await expect(
      triggerN8nScoring(job, { basics: {} }, baseOpts),
    ).rejects.toThrow(/already in progress/i);

    // The original pending request must be untouched and still resolvable.
    expect(
      resolveN8nScoringCallback("job-duplicate", { score: 50, reason: "ok" }),
    ).toBe(true);
    await expect(first).resolves.toEqual({ score: 50, reason: "ok" });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects immediately and cleans up the map when fetch resolves non-2xx", async () => {
    const { triggerN8nScoring, resolveN8nScoringCallback } = await import(
      "./n8n-scoring"
    );
    vi.mocked(global.fetch).mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => "internal error",
    } as Response);

    const job = createJob({ id: "job-http-fail" });

    await expect(
      triggerN8nScoring(job, { basics: {} }, baseOpts),
    ).rejects.toThrow(/failed to trigger n8n scoring/i);

    // Cleaned up: resolving this jobId afterward is a no-op.
    expect(
      resolveN8nScoringCallback("job-http-fail", { score: 1, reason: "x" }),
    ).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects immediately and cleans up the map when fetch throws a network error", async () => {
    const { triggerN8nScoring, resolveN8nScoringCallback } = await import(
      "./n8n-scoring"
    );
    vi.mocked(global.fetch).mockRejectedValue(new Error("network down"));

    const job = createJob({ id: "job-network-fail" });

    await expect(
      triggerN8nScoring(job, { basics: {} }, baseOpts),
    ).rejects.toThrow(/failed to trigger n8n scoring/i);

    expect(
      resolveN8nScoringCallback("job-network-fail", { score: 1, reason: "x" }),
    ).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects with LlmNotConfiguredError immediately, without calling fetch, when webhookUrl is not configured", async () => {
    const { triggerN8nScoring } = await import("./n8n-scoring");

    const job = createJob({ id: "job-no-url" });

    await expect(
      triggerN8nScoring(job, { basics: {} }, { ...baseOpts, webhookUrl: "  " }),
    ).rejects.toThrow(LlmNotConfiguredError);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("times out after timeoutMs, rejects with LlmNotConfiguredError, and cleans up the map", async () => {
    const { triggerN8nScoring, resolveN8nScoringCallback } = await import(
      "./n8n-scoring"
    );
    vi.mocked(global.fetch).mockResolvedValue({ ok: true } as Response);

    const job = createJob({ id: "job-timeout" });
    const resultPromise = triggerN8nScoring(job, { basics: {} }, {
      ...baseOpts,
      timeoutMs: 5_000,
    });
    resultPromise.catch(() => {}); // avoid unhandled-rejection noise before assertion

    await vi.advanceTimersByTimeAsync(5_000);

    await expect(resultPromise).rejects.toThrow(LlmNotConfiguredError);
    await expect(resultPromise).rejects.toThrow(/timed out/i);

    // Cleaned up: no callback can land after the timeout fired.
    expect(
      resolveN8nScoringCallback("job-timeout", { score: 1, reason: "x" }),
    ).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
