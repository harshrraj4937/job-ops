# JobSpy Posted-Within Date Filter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a "posted within" recency filter (Today / 7 days / 30 days / 3 months-wide) to the `/jobs/ready` search config, apply it as JobSpy's real `hours_old` query param for Indeed/LinkedIn/Glassdoor, and let the AI "Generate search" feature set it from freeform prompts.

**Architecture:** Thread a new `postedWithinDays: number | null` field through the existing per-run config pipeline (`PipelineConfig` / `PipelineSearchPresetConfig`) end to end: UI form → `POST /api/pipeline/run` → `runPipeline()` → `discoverJobsStep()`'s existing per-run `runSettings` override bag (the same mechanism that already carries `jobspyResultsWanted`) → `extractors/jobspy/manifest.ts` → `runJobSpy({ hoursOld })`. No new context field, no new persisted setting — reuses the codebase's existing per-run settings-override convention.

**Tech Stack:** TypeScript, Express + Zod validation, React + react-hook-form, Vitest.

**Spec:** `docs/superpowers/specs/2026-08-23-jobspy-posted-within-filter-design.md`

## Global Constraints

- Filter applies **only** to JobSpy sources (indeed/linkedin/glassdoor). Other 9 pipeline extractors ignore it — no changes to them.
- Bucket values are exactly `1 | 7 | 30 | null`. `null` means "no cap" (omit `hours_old` entirely), never a 90-day cap.
- `hours_old` mapping: `1 day → 24`, `7 days → 168`, `30 days → 720`, `null → undefined` (omitted from the call).
- Default value everywhere is `null` (unchanged current behavior — JobSpy's own `JOBSPY_HOURS_OLD` env default, currently 72h, still applies underneath when `hoursOld` is omitted; this plan does not change that env default).
- Follow existing codebase conventions exactly: per-run extractor tuning flows through `context.settings` (the `runSettings` bag in `discover-jobs.ts`), the same way `jobspyResultsWanted` already does. Do not add a new field to `ExtractorRuntimeContext`.

---

### Task 1: Shared types + discovery-step wiring (`jobspyHoursOld` derivation)

**Files:**
- Modify: `shared/src/types/pipeline.ts` (add field to `PipelineConfig` interface, ~line 88-106)
- Modify: `orchestrator/src/server/pipeline/steps/discover-jobs.ts` (extend `runSettings` derivation, ~line 231-242)
- Modify: `orchestrator/src/server/pipeline/orchestrator.ts` (add default, ~line 64-74)
- Test: `orchestrator/src/server/pipeline/steps/discover-jobs.test.ts`

**Interfaces:**
- Produces: `PipelineConfig.postedWithinDays?: number | null` (consumed by Task 3's route handler and by this task's own `discoverJobsStep`).
- Produces: when `mergedConfig.postedWithinDays` is `1`, `7`, or `30`, every extractor's `context.settings.jobspyHoursOld` is set to the stringified hour count (`"24"`, `"168"`, `"720"`); when `null`/`undefined`, the key is absent. Consumed by Task 2's `extractors/jobspy/manifest.ts`.

- [ ] **Step 1: Add `postedWithinDays` to `PipelineConfig`**

In `shared/src/types/pipeline.ts`, in the `PipelineConfig` interface (currently ends at line 106), add:

```ts
export interface PipelineConfig {
  topN: number; // Number of top jobs to process
  minSuitabilityScore: number; // Minimum score to auto-process
  sources: ExtractorSourceId[]; // Job sources to crawl
  outputDir: string; // Directory for generated PDFs
  locationIntent?: LocationIntent;
  scoringInstructions?: string;
  runBudget?: number;
  enableCrawling?: boolean;
  enableScoring?: boolean;
  enableImporting?: boolean;
  enableAutoTailoring?: boolean;
  watchlistSelectedSourceIds?: string[] | null;
  // Search-time recency filter, JobSpy sources only (indeed/linkedin/glassdoor).
  // 1 = today (24h), 7 = last 7 days (168h), 30 = last 30 days (720h),
  // null/undefined = no cap (wide search, current default behavior).
  postedWithinDays?: number | null;
}
```

- [ ] **Step 2: Write the failing test for `runSettings` derivation**

Add to `orchestrator/src/server/pipeline/steps/discover-jobs.test.ts`, right after the existing `"overrides persisted extractor limits with the normalized run budget"` test (ends ~line 230):

```ts
  it("derives jobspyHoursOld from postedWithinDays for jobspy sources", async () => {
    const settingsRepo = await import("@server/repositories/settings");
    const registryModule = await import("@server/extractors/registry");
    const jobspyManifest = {
      id: "jobspy",
      displayName: "JobSpy",
      providesSources: ["indeed", "linkedin", "glassdoor"],
      run: vi.fn().mockResolvedValue({ success: true, jobs: [] }),
    };

    vi.mocked(settingsRepo.getAllSettings).mockResolvedValue({
      searchTerms: JSON.stringify(["engineer"]),
    } as any);
    vi.mocked(registryModule.getExtractorRegistry).mockResolvedValue({
      manifests: new Map([["jobspy", jobspyManifest as any]]),
      manifestBySource: new Map([
        ["indeed", jobspyManifest as any],
        ["linkedin", jobspyManifest as any],
      ]),
      availableSources: ["indeed", "linkedin"],
    } as any);

    await discoverJobsStep({
      mergedConfig: {
        ...baseConfig,
        sources: ["indeed", "linkedin"],
        postedWithinDays: 7,
      },
    });

    expect(jobspyManifest.run).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: expect.objectContaining({ jobspyHoursOld: "168" }),
      }),
    );
  });

  it("omits jobspyHoursOld when postedWithinDays is null", async () => {
    const settingsRepo = await import("@server/repositories/settings");
    const registryModule = await import("@server/extractors/registry");
    const jobspyManifest = {
      id: "jobspy",
      displayName: "JobSpy",
      providesSources: ["indeed", "linkedin", "glassdoor"],
      run: vi.fn().mockResolvedValue({ success: true, jobs: [] }),
    };

    vi.mocked(settingsRepo.getAllSettings).mockResolvedValue({
      searchTerms: JSON.stringify(["engineer"]),
    } as any);
    vi.mocked(registryModule.getExtractorRegistry).mockResolvedValue({
      manifests: new Map([["jobspy", jobspyManifest as any]]),
      manifestBySource: new Map([["indeed", jobspyManifest as any]]),
      availableSources: ["indeed"],
    } as any);

    await discoverJobsStep({
      mergedConfig: {
        ...baseConfig,
        sources: ["indeed"],
        postedWithinDays: null,
      },
    });

    const calledSettings = jobspyManifest.run.mock.calls[0]?.[0]?.settings;
    expect(calledSettings).not.toHaveProperty("jobspyHoursOld");
  });
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npm --workspace orchestrator run test:run -- src/server/pipeline/steps/discover-jobs.test.ts`
Expected: FAIL — `jobspyHoursOld` not present in `settings` (property doesn't exist yet).

- [ ] **Step 4: Implement `jobspyHoursOld` derivation**

In `orchestrator/src/server/pipeline/steps/discover-jobs.ts`, add a helper function near the top of the file (after imports, before `DISCOVERY_CONCURRENCY`):

```ts
const POSTED_WITHIN_DAYS_TO_HOURS: Record<number, number> = {
  1: 24,
  7: 168,
  30: 720,
};

function derivePostedWithinHours(
  postedWithinDays: number | null | undefined,
): number | null {
  if (postedWithinDays == null) return null;
  return POSTED_WITHIN_DAYS_TO_HOURS[postedWithinDays] ?? null;
}
```

Then modify the `runSettings` block (currently lines 231-242):

```ts
  const postedWithinHours = derivePostedWithinHours(
    args.mergedConfig.postedWithinDays,
  );
  const runSettings = {
    ...(args.mergedConfig.runBudget !== undefined
      ? Object.fromEntries(
          Object.entries(
            deriveExtractorLimits({
              budget: args.mergedConfig.runBudget,
              searchTerms,
              sources: compatibleSources,
            }),
          ).map(([key, value]) => [key, String(value)]),
        )
      : {}),
    ...(postedWithinHours != null
      ? { jobspyHoursOld: String(postedWithinHours) }
      : {}),
  };
```

- [ ] **Step 5: Add the default to `orchestrator.ts`**

In `orchestrator/src/server/pipeline/orchestrator.ts`, in `DEFAULT_CONFIG` (currently lines 64-74), add:

```ts
const DEFAULT_CONFIG: PipelineConfig = {
  topN: 10,
  minSuitabilityScore: 50,
  sources: ["gradcracker", "indeed", "linkedin", "ukvisajobs"],
  outputDir: join(getDataDir(), "pdfs"),
  enableCrawling: true,
  enableScoring: true,
  enableImporting: true,
  enableAutoTailoring: true,
  postedWithinDays: null,
};
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `npm --workspace orchestrator run test:run -- src/server/pipeline/steps/discover-jobs.test.ts`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add shared/src/types/pipeline.ts orchestrator/src/server/pipeline/steps/discover-jobs.ts orchestrator/src/server/pipeline/steps/discover-jobs.test.ts orchestrator/src/server/pipeline/orchestrator.ts
git commit -m "feat: derive jobspyHoursOld from postedWithinDays in discovery step"
```

---

### Task 2: JobSpy manifest passes `hoursOld` to `runJobSpy`

**Files:**
- Modify: `extractors/jobspy/manifest.ts`
- Test: `extractors/jobspy/tests/manifest.test.ts`

**Interfaces:**
- Consumes: `context.settings.jobspyHoursOld` (string, from Task 1).
- Consumes: `runJobSpy(options: RunJobSpyOptions)` where `RunJobSpyOptions.hoursOld?: number` (already exists, `extractors/jobspy/src/run.ts:159-171`) — no changes needed to `run.ts`.

- [ ] **Step 1: Write the failing test**

Add to `extractors/jobspy/tests/manifest.test.ts`, inside the existing `describe("JobSpy manifest map-radius planning", ...)` block, after the last test:

```ts
  it("passes hoursOld from settings.jobspyHoursOld to runJobSpy", async () => {
    await manifest.run({
      source: "indeed",
      selectedSources: ["indeed"],
      settings: { jobspyHoursOld: "168" },
      searchTerms: ["developer"],
      selectedCountry: "united kingdom",
    } as ExtractorRuntimeContext);

    expect(runJobSpyMock).toHaveBeenCalledWith(
      expect.objectContaining({ hoursOld: 168 }),
    );
  });

  it("omits hoursOld when settings.jobspyHoursOld is not set", async () => {
    await manifest.run({
      source: "indeed",
      selectedSources: ["indeed"],
      settings: {},
      searchTerms: ["developer"],
      selectedCountry: "united kingdom",
    } as ExtractorRuntimeContext);

    expect(runJobSpyMock).toHaveBeenCalledWith(
      expect.objectContaining({ hoursOld: undefined }),
    );
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run (from repo root): `npm --workspace orchestrator run test:run -- ../extractors/jobspy/tests/manifest.test.ts`

(`extractors/jobspy` has no `package.json` and no own vitest config — its tests run through `orchestrator/vite.config.ts`, which includes `../extractors/**/tests/**/*.test.ts` and provides the `@shared` alias these tests need.)
Expected: FAIL — `runJobSpyMock` not called with `hoursOld` at all (property absent from the call, not merely `undefined`), so `objectContaining({ hoursOld: 168 })` fails.

- [ ] **Step 3: Implement**

In `extractors/jobspy/manifest.ts`, in the `run(context)` function, find the `runJobSpy({...})` call (currently starts at line 42). Add `hoursOld` to the options object:

```ts
    const hoursOld = context.settings.jobspyHoursOld
      ? parseInt(context.settings.jobspyHoursOld, 10)
      : undefined;

    const result = await runJobSpy({
      sites,
      searchTerms: context.searchTerms,
      locations,
      location:
        context.settings.searchCities ?? context.settings.jobspyLocation,
      resultsWanted,
      hoursOld,
      countryIndeed: context.settings.jobspyCountryIndeed,
      workplaceTypes: context.settings.workplaceTypes
        ? JSON.parse(context.settings.workplaceTypes)
        : undefined,
      onProgress: (event) => {
        // ...unchanged
```

(Insert the `hoursOld` computation just before the `runJobSpy({...})` call, and add the `hoursOld,` line into the options object — keep everything else in that call unchanged.)

- [ ] **Step 4: Run test to verify it passes**

Run (from repo root): `npm --workspace orchestrator run test:run -- ../extractors/jobspy/tests/manifest.test.ts`
Expected: PASS (all 4 tests, including the 2 pre-existing ones)

- [ ] **Step 5: Commit**

```bash
git add extractors/jobspy/manifest.ts extractors/jobspy/tests/manifest.test.ts
git commit -m "feat: pass jobspyHoursOld setting through as JobSpy hoursOld param"
```

---

### Task 3: API validation and route forwarding

**Files:**
- Modify: `orchestrator/src/server/api/routes/pipeline.ts` (`runPipelineSchema` ~line 497-524, `pipelineSearchPresetConfigSchema` ~line 256-284, `runPipeline()` call ~line 619-633)
- Modify: `orchestrator/src/client/api/pipeline.ts` (`runPipeline()` param type, ~line 154-169)
- Test: `orchestrator/src/server/api/routes/pipeline.test.ts`

**Interfaces:**
- Consumes: `PipelineConfig.postedWithinDays` (Task 1).
- Produces: `POST /api/pipeline/run` and `POST /api/pipeline/search-presets` (create/update) accept `postedWithinDays: 1 | 7 | 30 | null | undefined` in their request bodies; validated values are forwarded into `runPipeline()`.

- [ ] **Step 1: Write the failing test**

Add to `orchestrator/src/server/api/routes/pipeline.test.ts`, inside the existing `"validates pipeline run payloads"` test (currently lines 706-754+), right after the existing `runPipeline` assertion block. Also add a new dedicated test for the rejection case, placed directly after that test:

```ts
  it("accepts and forwards postedWithinDays on a manual pipeline run", async () => {
    const { runPipeline } = await import("@server/pipeline/index");
    const res = await fetch(`${baseUrl}/api/pipeline/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sources: ["gradcracker"],
        postedWithinDays: 7,
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(runPipeline).toHaveBeenCalledWith(
      expect.objectContaining({ postedWithinDays: 7 }),
      expect.anything(),
    );
  });

  it("rejects an out-of-range postedWithinDays value", async () => {
    const res = await fetch(`${baseUrl}/api/pipeline/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sources: ["gradcracker"],
        postedWithinDays: 15,
      }),
    });
    expect(res.status).toBe(400);
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm --workspace orchestrator run test:run -- src/server/api/routes/pipeline.test.ts`
Expected: FAIL — `postedWithinDays` is stripped by Zod (unknown key, not yet in `runPipelineSchema`) so the first new test's `objectContaining({ postedWithinDays: 7 })` assertion fails; the second new test fails because `15` is currently silently dropped (200), not rejected (400).

- [ ] **Step 3: Implement schema + forwarding**

In `orchestrator/src/server/api/routes/pipeline.ts`, add a shared schema constant near the top of the schema definitions (right before `pipelineSearchPresetConfigSchema`, ~line 256):

```ts
const postedWithinDaysSchema = z
  .union([z.literal(1), z.literal(7), z.literal(30)])
  .nullable()
  .optional();
```

Add `postedWithinDays: postedWithinDaysSchema,` as a new field in `pipelineSearchPresetConfigSchema` (currently lines 256-284), right after `scoringInstructions`:

```ts
  scoringInstructions: z.string().trim().max(4000).optional().default(""),
  postedWithinDays: postedWithinDaysSchema,
  automaticPresetId: z
```

Add the same field to `runPipelineSchema` (currently lines 497-524), right after `scoringInstructions`:

```ts
  scoringInstructions: z.string().trim().max(4000).optional(),
  postedWithinDays: postedWithinDaysSchema,
  country: z.string().trim().optional(),
```

In the `POST /run` handler's `runPipeline(...)` call (currently ~lines 619-633), add the field to the config object passed through:

```ts
      runPipeline(
        {
          topN: config.topN,
          minSuitabilityScore: config.minSuitabilityScore,
          sources: config.sources,
          scoringInstructions: config.scoringInstructions,
          runBudget: config.runBudget,
          postedWithinDays: config.postedWithinDays,
          locationIntent,
          watchlistSelectedSourceIds: config.watchlistSelectedSourceIds,
        },
        {
          hostedUsageReservationId: pipelineUsage.reservation?.id ?? null,
        },
      ).catch((error) => {
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm --workspace orchestrator run test:run -- src/server/api/routes/pipeline.test.ts`
Expected: PASS

- [ ] **Step 5: Update the client API type**

In `orchestrator/src/client/api/pipeline.ts`, in `runPipeline()`'s config param type (currently lines 154-169), add the field after `scoringInstructions`:

```ts
export async function runPipeline(config?: {
  topN?: number;
  minSuitabilityScore?: number;
  sources?: JobSource[];
  runBudget?: number;
  searchTerms?: string[];
  scoringInstructions?: string;
  postedWithinDays?: number | null;
  country?: string;
  cityLocations?: string[];
  proximity?: LocationProximity | null;
  workplaceTypes?: Array<"remote" | "hybrid" | "onsite">;
  searchScope?: LocationSearchScope;
  matchStrictness?: LocationMatchStrictness;
  watchlistSelectedSourceIds?: string[];
}): Promise<{ message: string }> {
```

No test needed for this step alone — it's a type-only change exercised by Task 6's tests.

- [ ] **Step 6: Run full orchestrator typecheck**

Run: `npm run check:types`
Expected: no new type errors.

- [ ] **Step 7: Commit**

```bash
git add orchestrator/src/server/api/routes/pipeline.ts orchestrator/src/server/api/routes/pipeline.test.ts orchestrator/src/client/api/pipeline.ts
git commit -m "feat: validate and forward postedWithinDays through pipeline run API"
```

---

### Task 4: AI "Generate search" plan integration

**Files:**
- Modify: `orchestrator/src/server/services/pipeline-search-plan.ts`
- Test: `orchestrator/src/server/api/routes/pipeline.test.ts` (extends the existing `"plans a natural-language pipeline search in the API envelope"` integration test)

**Interfaces:**
- Consumes: `PipelineSearchPresetConfig.postedWithinDays` (Task 3's schema; the TS type from Task 1's sibling type already covers this — see Step 1 below for adding it to `PipelineSearchPresetConfig` specifically).
- Produces: `normalizePipelineSearchPlanConfig()` output always includes a valid `postedWithinDays` (`1 | 7 | 30 | null`), consumed by the client in Task 6.

- [ ] **Step 1: Add `postedWithinDays` to `PipelineSearchPresetConfig`**

In `shared/src/types/pipeline.ts`, in the `PipelineSearchPresetConfig` interface (currently lines 220-238), add the field after `scoringInstructions`:

```ts
export interface PipelineSearchPresetConfig {
  searchTerms: string[];
  sources: ExtractorSourceId[];
  country: string;
  cityLocations: string[];
  locationMode?: LocationInputMode;
  proximity?: LocationProximity | null;
  workplaceTypes: Array<"remote" | "hybrid" | "onsite">;
  searchScope: LocationSearchScope;
  matchStrictness: LocationMatchStrictness;
  topN: number;
  minSuitabilityScore: number;
  runBudget: number;
  scoringInstructions?: string;
  // Search-time recency filter, JobSpy sources only. See PipelineConfig for
  // bucket semantics (1/7/30/null).
  postedWithinDays?: number | null;
  automaticPresetId?: PipelineSearchPresetMode;
  watchlistSelectedSourceIds?: string[];
}
```

- [ ] **Step 2: Write the failing test**

Extend the existing test `"plans a natural-language pipeline search in the API envelope"` in `orchestrator/src/server/api/routes/pipeline.test.ts` (starts ~line 281). Add `postedWithinDays: null` to the `currentConfig` object (~line 282-295), add `postedWithinDays: 7` to the mocked LLM response's `config` object (~line 299-317), and add `postedWithinDays: 7` to the final assertion's `objectContaining` block (~line 350-365):

```ts
    const currentConfig: PipelineSearchPresetConfig = {
      searchTerms: ["backend engineer"],
      sources: ["linkedin"],
      country: "united kingdom",
      cityLocations: ["London"],
      workplaceTypes: ["remote", "hybrid"],
      searchScope: "selected_only",
      matchStrictness: "exact_only",
      topN: 10,
      minSuitabilityScore: 55,
      runBudget: 250,
      scoringInstructions: "",
      postedWithinDays: null,
      automaticPresetId: "custom",
    };
    mockCallJson.mockResolvedValueOnce({
      success: true,
      data: {
        config: {
          searchTerms: [
            "Senior Backend Engineer",
            "Platform Engineer",
            "Senior Backend Engineer",
          ],
          sources: ["naukri", "manual", "linkedin"],
          country: "United Kingdom",
          cityLocations: [],
          workplaceTypes: ["remote"],
          searchScope: "selected_plus_remote_worldwide",
          matchStrictness: "flexible",
          topN: 80,
          minSuitabilityScore: -10,
          runBudget: 5000,
          scoringInstructions:
            "Prioritize senior backend platform roles and remote-first options.",
          postedWithinDays: 7,
          automaticPresetId: "detailed",
        },
        summary:
          "The search was updated to focus on senior backend/platform roles.",
        warnings: ["Assumed remote-first roles."],
      },
    });
```

And in the final assertion block:

```ts
    expect(body.data.config).toEqual(
      expect.objectContaining({
        searchTerms: ["Senior Backend Engineer", "Platform Engineer"],
        sources: ["linkedin"],
        country: "united kingdom",
        cityLocations: [],
        workplaceTypes: ["remote"],
        searchScope: "selected_plus_remote_worldwide",
        matchStrictness: "flexible",
        topN: 50,
        minSuitabilityScore: 0,
        runBudget: 1000,
        scoringInstructions:
          "Prioritize senior backend platform roles and remote-first options.",
        postedWithinDays: 7,
        automaticPresetId: "detailed",
      }),
    );
```

Add a second new test right after the existing one, for the fallback/unset case:

```ts
  it("keeps postedWithinDays unset when the AI response omits it", async () => {
    const currentConfig: PipelineSearchPresetConfig = {
      searchTerms: ["backend engineer"],
      sources: ["linkedin"],
      country: "united kingdom",
      cityLocations: ["London"],
      workplaceTypes: ["remote", "hybrid"],
      searchScope: "selected_only",
      matchStrictness: "exact_only",
      topN: 10,
      minSuitabilityScore: 55,
      runBudget: 250,
      scoringInstructions: "",
      postedWithinDays: 30,
      automaticPresetId: "custom",
    };
    mockCallJson.mockResolvedValueOnce({
      success: true,
      data: {
        config: {
          searchTerms: ["Backend Engineer"],
          sources: ["linkedin"],
          country: "united kingdom",
          cityLocations: ["London"],
          workplaceTypes: ["remote", "hybrid"],
          searchScope: "selected_only",
          matchStrictness: "exact_only",
          topN: 10,
          minSuitabilityScore: 55,
          runBudget: 250,
          scoringInstructions: "",
          automaticPresetId: "custom",
        },
        summary: "No changes needed.",
        warnings: [],
      },
    });

    const res = await fetch(`${baseUrl}/api/pipeline/search-plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Keep everything the same.",
        currentConfig,
      }),
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.config.postedWithinDays).toBe(30);
  });
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `npm --workspace orchestrator run test:run -- src/server/api/routes/pipeline.test.ts`
Expected: FAIL — `postedWithinDays` missing from the response config (not yet in the JSON schema or normalizer), so both new/extended assertions fail.

- [ ] **Step 4: Implement schema, normalizer, and prompt rule**

In `orchestrator/src/server/services/pipeline-search-plan.ts`, add `postedWithinDays` to `SEARCH_PLAN_SCHEMA`'s `config.properties` (currently lines 58-103), right after `scoringInstructions`:

```ts
          scoringInstructions: { type: "string" },
          postedWithinDays: {
            type: ["number", "null"],
            enum: [1, 7, 30, null],
          },
          automaticPresetId: {
```

Add `"postedWithinDays"` to the `required` array (currently lines 104-117):

```ts
        required: [
          "searchTerms",
          "sources",
          "country",
          "cityLocations",
          "workplaceTypes",
          "searchScope",
          "matchStrictness",
          "topN",
          "minSuitabilityScore",
          "runBudget",
          "scoringInstructions",
          "postedWithinDays",
          "automaticPresetId",
        ],
```

Add a normalizer function near the other normalizer helpers (after `normalizeScoringInstructions`, ~line 262):

```ts
const POSTED_WITHIN_DAYS_VALUES = [1, 7, 30] as const;

function normalizePostedWithinDays(
  value: unknown,
  fallback: number | null,
): number | null {
  if (value === null) return null;
  if (
    typeof value === "number" &&
    POSTED_WITHIN_DAYS_VALUES.includes(value as 1 | 7 | 30)
  ) {
    return value;
  }
  return fallback;
}
```

In `normalizePipelineSearchPlanConfig()`, add the field to the `config` object being built (currently lines 358-401), right after `scoringInstructions`:

```ts
    scoringInstructions: normalizeScoringInstructions(
      candidate?.scoringInstructions,
      currentConfig.scoringInstructions ?? "",
    ),
    postedWithinDays: normalizePostedWithinDays(
      candidate?.postedWithinDays,
      currentConfig.postedWithinDays ?? null,
    ),
    automaticPresetId: PRESET_VALUES.includes(
```

Add a new rule to `buildPrompt()`'s rules list (currently lines 428-435), after the scoring-instructions rule:

```ts
    "- Convert explicit ranking preferences into scoringInstructions. Examples: salary floor, lower-score graduate programs, prioritize sponsorship, prefer backend API work.",
    "- Do not invent scoring preferences. If the user did not specify ranking preferences, keep current scoringInstructions.",
    "- If the user mentions a recency requirement (e.g. 'posted today', 'this week', 'last 7 days', 'last month', 'last 30 days', 'last 3 months'), set postedWithinDays to the closest bucket: today -> 1, this week/7 days -> 7, this month/30 days -> 30, 3 months or broader or no mention -> null.",
    "- Do not invent a recency preference the user didn't state. If they did not mention timing, keep current postedWithinDays.",
    "- Write summary in neutral product voice, not first person. Use wording like 'The search was updated...' or 'Search settings were updated...', never 'I updated...' or 'I have updated...'.",
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm --workspace orchestrator run test:run -- src/server/api/routes/pipeline.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add shared/src/types/pipeline.ts orchestrator/src/server/services/pipeline-search-plan.ts orchestrator/src/server/api/routes/pipeline.test.ts
git commit -m "feat: teach AI search-plan generator to set postedWithinDays from prompt recency cues"
```

---

### Task 5: Client shared types and "Posted within" UI control

**Files:**
- Modify: `orchestrator/src/client/pages/orchestrator/automatic-run.ts` (add type + bucket helpers)
- Modify: `orchestrator/src/client/pages/orchestrator/AutomaticRunSettingsCard.tsx` (add UI control to `AutomaticRunAdvancedSettings`)
- Test: `orchestrator/src/client/pages/orchestrator/automatic-run.test.ts` (new assertions for the bucket helpers)

**Interfaces:**
- Produces: `AutomaticRunValues.postedWithinDays: number | null` (consumed by Task 6).
- Produces: `PostedWithinBucket` type (`"today" | "week" | "month" | "wide"`) and two pure helpers: `postedWithinDaysToBucket(days: number | null): PostedWithinBucket` and `postedWithinBucketToDays(bucket: PostedWithinBucket): number | null` (consumed by Task 6's `AutomaticRunTab.tsx`, and internally by this task's UI control).
- Produces: `AutomaticRunAdvancedSettings` gets two new props: `postedWithinDays: number | null` and `onPostedWithinDaysChange: (value: number | null) => void` (consumed by Task 6's usage of this component).

- [ ] **Step 1: Write the failing test for the bucket helpers**

Check whether `orchestrator/src/client/pages/orchestrator/automatic-run.test.ts` exists:

Run: `ls orchestrator/src/client/pages/orchestrator/automatic-run.test.ts`

If it exists, add the following `describe` block at the end of the file. If it does not exist, create it with this content (plus `import { describe, expect, it } from "vitest";` at the top):

```ts
import { describe, expect, it } from "vitest";
import {
  postedWithinBucketToDays,
  postedWithinDaysToBucket,
} from "./automatic-run";

describe("posted-within bucket helpers", () => {
  it("maps days to buckets", () => {
    expect(postedWithinDaysToBucket(1)).toBe("today");
    expect(postedWithinDaysToBucket(7)).toBe("week");
    expect(postedWithinDaysToBucket(30)).toBe("month");
    expect(postedWithinDaysToBucket(null)).toBe("wide");
    expect(postedWithinDaysToBucket(15)).toBe("wide");
  });

  it("maps buckets back to days", () => {
    expect(postedWithinBucketToDays("today")).toBe(1);
    expect(postedWithinBucketToDays("week")).toBe(7);
    expect(postedWithinBucketToDays("month")).toBe(30);
    expect(postedWithinBucketToDays("wide")).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --workspace orchestrator run test:run -- src/client/pages/orchestrator/automatic-run.test.ts`
Expected: FAIL — `postedWithinBucketToDays` / `postedWithinDaysToBucket` are not exported yet.

- [ ] **Step 3: Implement the type and helpers**

In `orchestrator/src/client/pages/orchestrator/automatic-run.ts`, add to the `AutomaticRunValues` interface (currently lines 29-42), after `scoringInstructions`:

```ts
export interface AutomaticRunValues {
  topN: number;
  minSuitabilityScore: number;
  searchTerms: string[];
  scoringInstructions: string;
  postedWithinDays: number | null;
  runBudget: number;
  country: string;
  cityLocations: string[];
  locationMode: LocationInputMode;
  proximity: LocationProximity | null;
  workplaceTypes: WorkplaceType[];
  searchScope: LocationSearchScope;
  matchStrictness: LocationMatchStrictness;
  watchlistSelectedSourceIds?: string[];
}
```

Add the bucket type and helpers near the top of the file, after the `WORKPLACE_TYPE_OPTIONS` constant (currently lines 22-26):

```ts
export type PostedWithinBucket = "today" | "week" | "month" | "wide";

export const POSTED_WITHIN_OPTIONS: Array<{
  value: PostedWithinBucket;
  label: string;
  description: string;
}> = [
  { value: "today", label: "Today", description: "Posted in the last 24 hours." },
  { value: "week", label: "7 days", description: "Posted in the last week." },
  { value: "month", label: "30 days", description: "Posted in the last month." },
  {
    value: "wide",
    label: "3 months",
    description: "No recency cap — the widest search.",
  },
];

export function postedWithinDaysToBucket(
  days: number | null,
): PostedWithinBucket {
  if (days === 1) return "today";
  if (days === 7) return "week";
  if (days === 30) return "month";
  return "wide";
}

export function postedWithinBucketToDays(
  bucket: PostedWithinBucket,
): number | null {
  if (bucket === "today") return 1;
  if (bucket === "week") return 7;
  if (bucket === "month") return 30;
  return null;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm --workspace orchestrator run test:run -- src/client/pages/orchestrator/automatic-run.test.ts`
Expected: PASS

- [ ] **Step 5: Add the UI control to `AutomaticRunAdvancedSettings`**

In `orchestrator/src/client/pages/orchestrator/AutomaticRunSettingsCard.tsx`:

Add imports at the top:

```ts
import {
  type AutomaticRunValues,
  MATCH_STRICTNESS_OPTIONS,
  parseCityLocationsInput,
  type PostedWithinBucket,
  POSTED_WITHIN_OPTIONS,
  postedWithinBucketToDays,
  postedWithinDaysToBucket,
  SEARCH_SCOPE_OPTIONS,
  WORKPLACE_TYPE_OPTIONS,
  type WorkplaceType,
} from "./automatic-run";
```

Add two new props to `AutomaticRunAdvancedSettingsProps` (currently lines 323-339):

```ts
interface AutomaticRunAdvancedSettingsProps {
  searchScope: LocationSearchScope;
  matchStrictness: LocationMatchStrictness;
  postedWithinDays: number | null;
  advancedOpen: boolean;
  topNInput: string;
  minScoreInput: string;
  runBudgetInput: string;
  minRunBudget: number;
  maxRunBudget: number;
  onSearchScopeChange: (value: LocationSearchScope) => void;
  onMatchStrictnessChange: (value: LocationMatchStrictness) => void;
  onPostedWithinDaysChange: (value: number | null) => void;
  onAdvancedOpenChange: (open: boolean) => void;
  onTopNInputChange: (value: string) => void;
  onMinScoreInputChange: (value: string) => void;
  onRunBudgetInputChange: (value: string) => void;
  onRunBudgetInputBlur: () => void;
}
```

Update the `AutomaticRunAdvancedSettings` function signature (currently lines 341-357) to destructure the two new props:

```ts
export function AutomaticRunAdvancedSettings({
  searchScope,
  matchStrictness,
  postedWithinDays,
  advancedOpen,
  topNInput,
  minScoreInput,
  runBudgetInput,
  minRunBudget,
  maxRunBudget,
  onSearchScopeChange,
  onMatchStrictnessChange,
  onPostedWithinDaysChange,
  onAdvancedOpenChange,
  onTopNInputChange,
  onMinScoreInputChange,
  onRunBudgetInputChange,
  onRunBudgetInputBlur,
}: AutomaticRunAdvancedSettingsProps) {
```

Inside the accordion content (currently the `<div className="flex flex-col gap-6">` block starting ~line 374), add a new "Posted within" group right before the `grid gap-4 md:grid-cols-2` block that holds Location scope / Match strictness:

```tsx
            <div className="flex flex-col gap-6">
              <div className="flex flex-col gap-3">
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                  Posted within
                </p>
                <AutomaticChoiceCardGroup
                  ariaLabel="Posted within"
                  value={postedWithinDaysToBucket(postedWithinDays)}
                  columns={4}
                  options={POSTED_WITHIN_OPTIONS}
                  onValueChange={(bucket: PostedWithinBucket) =>
                    onPostedWithinDaysChange(postedWithinBucketToDays(bucket))
                  }
                />
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <RadioOptionGroup
                  label="Location scope"
```

(Everything from `<div className="grid gap-4 md:grid-cols-2">` onward stays exactly as it already is — this only inserts the new block before it.)

- [ ] **Step 6: Run the full client typecheck**

Run: `npm run check:types`
Expected: no new type errors (this step will show errors from Task 6 not yet being done, since `AutomaticRunTab.tsx` doesn't yet pass the new required props — that's expected and resolved in Task 6. If you want a clean typecheck at this checkpoint, temporarily mark the two new props optional; otherwise proceed straight to Task 6 before running this typecheck).

- [ ] **Step 7: Commit**

```bash
git add orchestrator/src/client/pages/orchestrator/automatic-run.ts orchestrator/src/client/pages/orchestrator/automatic-run.test.ts orchestrator/src/client/pages/orchestrator/AutomaticRunSettingsCard.tsx
git commit -m "feat: add Posted-within choice group to advanced search settings UI"
```

---

### Task 6: Wire `AutomaticRunTab.tsx` and `usePipelineControls.ts` end to end

**Files:**
- Modify: `orchestrator/src/client/pages/orchestrator/AutomaticRunTab.tsx`
- Modify: `orchestrator/src/client/pages/orchestrator/usePipelineControls.ts`
- Test: `orchestrator/src/client/pages/orchestrator/AutomaticRunTab.test.tsx`

**Interfaces:**
- Consumes: `AutomaticRunValues.postedWithinDays`, `AutomaticRunAdvancedSettings`'s new props (Task 5).
- Consumes: `PipelineSearchPresetConfig.postedWithinDays` (Task 4), `api.runPipeline`'s `postedWithinDays` param (Task 3).
- Produces: a fully working UI control whose value round-trips through save/apply/AI-plan and is sent on `handleSaveAndRun`.

- [ ] **Step 1: Write the failing test**

Add to `orchestrator/src/client/pages/orchestrator/AutomaticRunTab.test.tsx`, following the exact pattern used by the neighboring test `"submits workplace types in onSaveAndRun values"` (renders `<AutomaticRunTab>` directly with the minimal required props, uses `fireEvent.click` + `screen.getByRole`/`getByLabelText`, and asserts via `waitFor(() => expect(onSaveAndRun).toHaveBeenCalledWith(...))`):

```ts
  it("defaults posted-within to the wide 3-month option", () => {
    render(
      <AutomaticRunTab
        open
        settings={createAppSettings()}
        enabledSources={["linkedin"]}
        pipelineSources={["linkedin"]}
        onToggleSource={vi.fn()}
        onSetPipelineSources={vi.fn()}
        isPipelineRunning={false}
        onSaveAndRun={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Run settings" }));

    expect(screen.getByLabelText("3 months")).toBeChecked();
  });

  it("selecting a posted-within bucket updates the run request", async () => {
    const onSaveAndRun = vi.fn().mockResolvedValue(undefined);

    render(
      <AutomaticRunTab
        open
        settings={createAppSettings()}
        enabledSources={["linkedin"]}
        pipelineSources={["linkedin"]}
        onToggleSource={vi.fn()}
        onSetPipelineSources={vi.fn()}
        isPipelineRunning={false}
        onSaveAndRun={onSaveAndRun}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Run settings" }));
    fireEvent.click(screen.getByLabelText("7 days"));
    fireEvent.click(screen.getByRole("button", { name: "Run search" }));

    await waitFor(() => {
      expect(onSaveAndRun).toHaveBeenCalledWith(
        expect.objectContaining({ postedWithinDays: 7 }),
      );
    });
  });
```

(`createAppSettings` is already imported at the top of this test file from `@shared/testing/factories.js`; call it with no arguments for a bare default settings object, matching how other tests in this file that don't need specific overrides do it.)

- [ ] **Step 2: Run test to verify it fails**

Run: `npm --workspace orchestrator run test:run -- src/client/pages/orchestrator/AutomaticRunTab.test.tsx`
Expected: FAIL — no "3 months" / "7 days" radio option exists yet in the rendered form.

- [ ] **Step 3: Wire the RHF form field**

In `orchestrator/src/client/pages/orchestrator/AutomaticRunTab.tsx`:

Add `postedWithinDays: number | null;` to `AutomaticRunFormValues` (currently lines 106-121), after `scoringInstructions`.

Add `postedWithinDays: null,` to `DEFAULT_VALUES` (currently lines 91-104), after `matchStrictness`:

```ts
const DEFAULT_VALUES: AutomaticRunValues = {
  topN: 10,
  minSuitabilityScore: 50,
  searchTerms: ["web developer"],
  scoringInstructions: "",
  postedWithinDays: null,
  runBudget: MIN_PIPELINE_RUN_BUDGET,
  country: "",
  cityLocations: [],
  locationMode: "radius",
  proximity: null,
  workplaceTypes: ["remote", "hybrid", "onsite"],
  searchScope: "selected_only",
  matchStrictness: "exact_only",
};
```

Add `postedWithinDays: DEFAULT_VALUES.postedWithinDays,` to the `useForm` `defaultValues` object (currently lines 189-206), after `matchStrictness`.

Add `const postedWithinDays = watch("postedWithinDays");` after the existing `const matchStrictness = watch("matchStrictness");` line (currently line 218).

In the `reset({...})` call inside the `useEffect` that loads remembered settings (currently lines 320-335), add `postedWithinDays: DEFAULT_VALUES.postedWithinDays,` after `matchStrictness: rememberedMatchStrictness,` — this field is intentionally **not** persisted/remembered (per spec, it's per-run only, not a saved setting), so it always resets to `null`.

Add `postedWithinDays,` to the `values` `useMemo` object (currently lines 370-395), after `matchStrictness,`, and add `postedWithinDays` to that `useMemo`'s dependency array (currently lines 396-409).

- [ ] **Step 4: Wire save/apply/AI-plan round-trip**

In `currentSavedSearchConfig` (currently lines 545-564), add `postedWithinDays: values.postedWithinDays,` after `scoringInstructions: values.scoringInstructions,`.

In `applySearchConfig` (currently lines 627-660+), add after the `scoringInstructions` `setValue` call:

```ts
    setValue("postedWithinDays", config.postedWithinDays ?? null, {
      shouldDirty: true,
    });
```

- [ ] **Step 5: Wire the `AutomaticRunAdvancedSettings` usage**

In the JSX where `AutomaticRunAdvancedSettings` is rendered (currently lines 931-960+), add the two new props:

```tsx
                <AutomaticRunAdvancedSettings
                  searchScope={searchScope}
                  matchStrictness={matchStrictness}
                  postedWithinDays={postedWithinDays}
                  advancedOpen={advancedOpen}
                  topNInput={topNInput}
                  minScoreInput={minScoreInput}
                  runBudgetInput={runBudgetInput}
                  minRunBudget={MIN_PIPELINE_RUN_BUDGET}
                  maxRunBudget={MAX_PIPELINE_RUN_BUDGET}
                  onSearchScopeChange={(value) =>
                    setValue("searchScope", value, { shouldDirty: true })
                  }
                  onMatchStrictnessChange={(value) =>
                    setValue("matchStrictness", value, { shouldDirty: true })
                  }
                  onPostedWithinDaysChange={(value) =>
                    setValue("postedWithinDays", value, { shouldDirty: true })
                  }
                  onAdvancedOpenChange={setAdvancedOpen}
```

(Leave the remaining props on this component exactly as they already are.)

- [ ] **Step 6: Thread through `usePipelineControls.ts`**

In `orchestrator/src/client/pages/orchestrator/usePipelineControls.ts`, add `postedWithinDays: number | null;` to `startPipelineRun`'s config param type (currently lines 108-123), after `scoringInstructions: string;`.

Add `postedWithinDays: config.postedWithinDays,` to the `api.runPipeline({...})` call inside `startPipelineRun` (currently lines 127-141), after `scoringInstructions: config.scoringInstructions,`.

In `handleSaveAndRunAutomatic`, the call to `startPipelineRun({...})` (currently lines 239-246) already spreads `...normalizedValues`, and `normalizedValues` is built as `{ ...values, runBudget: normalizePipelineRunBudget(values.runBudget) }` (currently lines 172-175) — since `values: AutomaticRunValues` now includes `postedWithinDays` (Task 5, Step 3), it is already included in the spread. No further change needed here.

- [ ] **Step 7: Run test to verify it passes**

Run: `npm --workspace orchestrator run test:run -- src/client/pages/orchestrator/AutomaticRunTab.test.tsx`
Expected: PASS

- [ ] **Step 8: Run the full orchestrator test suite and typecheck**

Run: `npm --workspace orchestrator run test:run`
Run: `npm run check:types`
Expected: all PASS, no new type errors.

- [ ] **Step 9: Commit**

```bash
git add orchestrator/src/client/pages/orchestrator/AutomaticRunTab.tsx orchestrator/src/client/pages/orchestrator/AutomaticRunTab.test.tsx orchestrator/src/client/pages/orchestrator/usePipelineControls.ts
git commit -m "feat: wire Posted-within filter through the /jobs/ready search config wizard"
```

---

## Manual verification (after all tasks complete)

- [ ] Run `docker compose up` (or the equivalent local dev command), open `/jobs/ready`, open the search config wizard, expand "Advanced search settings," confirm "Posted within" shows four options with "3 months" selected by default.
- [ ] Select "7 days," start a search with only `indeed`/`linkedin` selected as sources, and confirm (via server logs or a temporary log statement) that `runJobSpy` receives `hoursOld: 168`.
- [ ] Use "Generate search" with a prompt like "find jobs posted this week" and confirm the resulting config's "Posted within" control shows "7 days" selected.
- [ ] Confirm a source not backed by JobSpy (e.g. `gradcracker`) still runs normally regardless of the Posted-within selection (no errors, no unexpected filtering).
