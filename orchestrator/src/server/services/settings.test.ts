import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@server/repositories/settings", () => ({
  getAllSettings: vi.fn(),
}));

vi.mock("@infra/logger", () => ({
  logger: {
    warn: vi.fn(),
  },
}));

vi.mock("./design-resume", () => ({
  getCurrentDesignResumeOrNullOnLegacy: vi.fn(),
  designResumeToProfile: vi.fn(),
}));

vi.mock("./envSettings", () => ({
  getEnvSettingsData: vi.fn(),
  getOriginalEnvValue: vi.fn(),
}));

vi.mock("./profile", () => ({
  getProfile: vi.fn(),
}));

vi.mock("./resumeProjects", () => ({
  extractProjectsFromProfile: vi.fn(),
  resolveResumeProjectsSettings: vi.fn(),
}));

vi.mock("./rxresume", () => ({
  extractProjectsFromResume: vi.fn(),
  getResume: vi.fn(),
  RxResumeAuthConfigError: class RxResumeAuthConfigError extends Error {},
}));

import { logger } from "@infra/logger";
import { getAllSettings } from "@server/repositories/settings";
import {
  designResumeToProfile,
  getCurrentDesignResumeOrNullOnLegacy,
} from "./design-resume";
import { getEnvSettingsData, getOriginalEnvValue } from "./envSettings";
import { getProfile } from "./profile";
import {
  extractProjectsFromProfile,
  resolveResumeProjectsSettings,
} from "./resumeProjects";
import { extractProjectsFromResume } from "./rxresume";
import { getEffectiveSettings } from "./settings";

describe("getEffectiveSettings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getAllSettings).mockResolvedValue({});
    vi.mocked(getOriginalEnvValue).mockReturnValue(undefined);
    vi.mocked(getCurrentDesignResumeOrNullOnLegacy).mockResolvedValue({
      id: "primary",
      resumeJson: {},
    } as never);
    vi.mocked(designResumeToProfile).mockResolvedValue({
      basics: { name: "Local User" },
      sections: { projects: { items: [] } },
    } as never);
    vi.mocked(getEnvSettingsData).mockResolvedValue({} as never);
    vi.mocked(getProfile).mockResolvedValue({} as never);
    vi.mocked(extractProjectsFromProfile).mockReturnValue({
      catalog: [{ id: "local-project", label: "Local project" }],
      selectionItems: [],
    } as never);
    vi.mocked(extractProjectsFromResume).mockImplementation(() => {
      throw new Error("should not use RxResume extractor for local profile");
    });
    vi.mocked(resolveResumeProjectsSettings).mockImplementation(
      ({ catalog }) =>
        ({
          profileProjects: catalog,
          resumeProjects: {
            lockedProjectIds: [],
            aiSelectableProjectIds: [],
            maxProjects: 3,
          },
          defaultResumeProjects: {
            lockedProjectIds: [],
            aiSelectableProjectIds: [],
            maxProjects: 3,
          },
          overrideResumeProjects: null,
        }) as never,
    );
  });

  it("uses extractProjectsFromProfile for a local Resume Studio projection", async () => {
    const settings = await getEffectiveSettings();

    expect(extractProjectsFromProfile).toHaveBeenCalledTimes(1);
    expect(extractProjectsFromResume).not.toHaveBeenCalled();
    expect(settings.profileProjects).toEqual([
      { id: "local-project", label: "Local project" },
    ]);
  });

  it("falls back when no compatible local Resume Studio document is available", async () => {
    vi.mocked(getCurrentDesignResumeOrNullOnLegacy).mockResolvedValue(null);

    await expect(getEffectiveSettings()).resolves.toBeTruthy();
    expect(designResumeToProfile).not.toHaveBeenCalled();
  });

  it("does not warn when settings have no local or Reactive Resume base profile yet", async () => {
    vi.mocked(getCurrentDesignResumeOrNullOnLegacy).mockResolvedValue(null);
    vi.mocked(getProfile).mockRejectedValue(
      new Error(
        "Base resume not configured. Please select a base resume from your RxResume account in Settings.",
      ),
    );

    await expect(getEffectiveSettings()).resolves.toBeTruthy();
    expect(logger.warn).not.toHaveBeenCalledWith(
      "Failed to load base resume profile for settings",
      expect.any(Object),
    );
  });

  it("exposes purpose overrides and redacted purpose API key hints", async () => {
    vi.mocked(getAllSettings).mockResolvedValue({
      llmPurposeOverrides: JSON.stringify({
        tailoring: { provider: "openai", model: "gpt-5.4-mini" },
      }),
      llmPurposeApiKeys: JSON.stringify({ tailoring: "sk-purpose" }),
    } as never);

    const settings = await getEffectiveSettings();

    expect(settings.llmPurposeOverrides.override).toEqual({
      tailoring: { provider: "openai", model: "gpt-5.4-mini" },
    });
    expect(settings.llmPurposeApiKeyHints).toEqual({ tailoring: "sk-p" });
  });

  it("ignores an inherited model that is incompatible with Claude CLI", async () => {
    vi.mocked(getAllSettings).mockResolvedValue({
      llmProvider: "claude_cli",
    } as never);
    vi.mocked(getOriginalEnvValue).mockImplementation((key) =>
      key === "MODEL" ? "google/gemini-3-flash-preview" : undefined,
    );

    const settings = await getEffectiveSettings();

    expect(settings.model).toMatchObject({
      value: "claude-sonnet-5",
      default: "claude-sonnet-5",
      override: null,
    });
  });

  it("returns scoring provider default as 'in_process'", async () => {
    const settings = await getEffectiveSettings();

    expect(settings.scoringProvider).toMatchObject({
      value: "in_process",
      default: "in_process",
      override: null,
    });
  });

  it("returns n8nScoringWebhookUrl default as empty string", async () => {
    const settings = await getEffectiveSettings();

    expect(settings.n8nScoringWebhookUrl).toMatchObject({
      value: "",
      default: "",
      override: null,
    });
  });

  it("returns n8nScoringTimeoutMs default as 120000", async () => {
    const settings = await getEffectiveSettings();

    expect(settings.n8nScoringTimeoutMs).toMatchObject({
      value: 120000,
      default: 120000,
      override: null,
    });
  });

  it("round-trips scoringProvider through getEffectiveSettings", async () => {
    vi.mocked(getAllSettings).mockResolvedValue({
      scoringProvider: "n8n",
    } as never);

    const settings = await getEffectiveSettings();

    expect(settings.scoringProvider).toMatchObject({
      value: "n8n",
      default: "in_process",
      override: "n8n",
    });
  });

  it("round-trips n8nScoringWebhookUrl through getEffectiveSettings", async () => {
    vi.mocked(getAllSettings).mockResolvedValue({
      n8nScoringWebhookUrl: "https://n8n.example.com/webhook",
    } as never);

    const settings = await getEffectiveSettings();

    expect(settings.n8nScoringWebhookUrl).toMatchObject({
      value: "https://n8n.example.com/webhook",
      default: "",
      override: "https://n8n.example.com/webhook",
    });
  });

  it("round-trips n8nScoringTimeoutMs through getEffectiveSettings", async () => {
    vi.mocked(getAllSettings).mockResolvedValue({
      n8nScoringTimeoutMs: "60000",
    } as never);

    const settings = await getEffectiveSettings();

    expect(settings.n8nScoringTimeoutMs).toMatchObject({
      value: 60000,
      default: 120000,
      override: 60000,
    });
  });
});
