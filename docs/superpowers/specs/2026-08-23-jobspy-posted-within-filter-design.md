# JobSpy "Posted Within" Date Filter

Status: Approved for implementation
Date: 2026-08-23
Author: Claude (with Harshraj)

## Problem

Users searching on `/jobs/ready` (Automatic Run / search config wizard) have
no way to restrict discovery to recently-posted jobs. The onboarding AI
assistant already acknowledges this gap ("recency will be considered during
scoring, but results may include older postings") — recency today is only a
soft ranking hint fed into `scoringInstructions`, never an actual search-time
filter.

JobSpy (the extractor powering Indeed/LinkedIn/Glassdoor —
`extractors/jobspy/`) wraps python-jobspy's `scrape_jobs()`, which supports a
real `hours_old` parameter to filter jobs at query time
(confirmed via JobSpy docs, `/speedyapply/jobspy`). This parameter is already
threaded end-to-end in `extractors/jobspy/src/run.ts` and
`scrape_jobs.py` (hardcoded default 72h via env var) but is never exposed as
a caller-configurable option, nor surfaced anywhere in the UI or the
AI-generated search plan.

## Goal

Add a "Posted within" filter to the search config UI on `/jobs/ready`, wire
it through to JobSpy's `hours_old` for Indeed/LinkedIn/Glassdoor, and have the
AI "Generate search" feature set it automatically when the user's freeform
prompt mentions a recency requirement (e.g. "jobs posted this week").

## Non-goals

- Filtering results from the other 6 pipeline extractors (Adzuna, Naukri,
  Gradcracker, hiringcafe, startupjobs, workingnomads, golangjobs, jobindex,
  seek, fiveamsat, wazzuf, freehire, ukvisajobs) by recency. Those sources
  have no unified recency mechanism; adding one is out of scope for this
  change. They simply ignore the new setting.
- Changing the existing client-side `/jobs/discovered?postedWithin=` filter
  (`orchestrator/src/client/pages/orchestrator/constants.ts`,
  `matchesPostedWithin`). That filter hides already-discovered jobs from
  view after the fact; it is unrelated to search-time filtering and is left
  as-is.
- LinkedIn `easy_apply` / Indeed `job_type`+`is_remote` exclusivity rules
  around `hours_old` — the JobSpy wrapper (`scrape_jobs.py`) never sets
  `easy_apply` or `job_type`, so these documented JobSpy constraints don't
  apply to this codebase today, and this change does not need to guard
  against them.

## Bucket semantics

| UI label | `postedWithinDays` | JobSpy `hours_old` |
|---|---|---|
| Today | `1` | `24` |
| 7 days | `7` | `168` |
| 30 days | `30` | `720` |
| 3 months (wide search) | `null` | omitted — no cap, full normal JobSpy result set |

`null` is the default (current behavior, unchanged) and represents "search
everything," not a 90-day cap — confirmed with the user this must be a true
wide search, not a disguised cap.

## Scope decision

Filter applies **only** to JobSpy-backed sources (Indeed, LinkedIn,
Glassdoor). Confirmed with the user: no post-hoc filtering is added for the
other extractors. This keeps the feature honest about what's actually
enforceable — consistent with how the AI onboarding assistant already
phrases the limitation to users.

## Architecture

### 1. Shared types (`shared/src/types/pipeline.ts`)

Add `postedWithinDays?: number | null` to:
- `PipelineConfig` — the actual per-run pipeline config accepted by
  `runPipeline()`.
- `PipelineSearchPresetConfig` — the wizard/saved-search/AI-plan config
  shape (used by saved searches and the AI "Generate search" feature).

Valid values: `1 | 7 | 30 | null`. Anything else normalizes to `null`.

### 2. Server: discovery step reuses the existing per-run settings-override mechanism

`orchestrator/src/server/pipeline/steps/discover-jobs.ts` already has a
`runSettings` bag (line ~231) built once per pipeline run from
`args.mergedConfig.runBudget` via `deriveExtractorLimits()` (produces things
like `jobspyResultsWanted`, `gradcrackerMaxJobsPerTerm`, as stringified
values). This bag is merged over persisted settings and passed as
`context.settings` to every extractor's `manifest.run()`.

This change adds one more key to that same bag:

```ts
const postedWithinHours = mapPostedWithinDaysToHours(args.mergedConfig.postedWithinDays);
// merged into runSettings alongside the deriveExtractorLimits() output:
...(postedWithinHours != null ? { jobspyHoursOld: String(postedWithinHours) } : {}),
```

No new field on `ExtractorRuntimeContext` is introduced — this follows the
codebase's existing convention (JobSpy's `resultsWanted` already flows this
exact way via `context.settings.jobspyResultsWanted`) rather than inventing
a parallel mechanism. Non-JobSpy manifests simply never read this key.

### 3. `extractors/jobspy/manifest.ts`

Read `context.settings.jobspyHoursOld`, parse as int if present, and pass as
`hoursOld` to `runJobSpy()`. `extractors/jobspy/src/run.ts`'s `runJobSpy()`
already accepts `options.hoursOld` (used today only via `JOBSPY_HOURS_OLD`
env var fallback, default 72) — the manifest currently never sets it. This
is an additive one-line change at the call site in `manifest.ts`'s
`run(context)`.

`scrape_jobs.py` already reads `JOBSPY_HOURS_OLD` and passes it as
`hours_old` to `scrape_jobs()` for all three sites (LinkedIn, Indeed,
Glassdoor) it runs — no Python changes needed.

### 4. `orchestrator.ts` defaults

`DEFAULT_CONFIG` (in `pipeline/orchestrator.ts`) gets
`postedWithinDays: null` — default behavior is unchanged (full search,
matches current hardcoded 72h... actually note below).

**Note on default-value change**: today `JOBSPY_HOURS_OLD` defaults to `72`
(3 days) via `scrape_jobs.py`'s env fallback whenever the manifest doesn't
pass `hoursOld` explicitly. Once the manifest is changed to explicitly pass
`hoursOld: undefined` when `jobspyHoursOld` is unset, `runJobSpy()`'s own
default (`options.hoursOld ?? process.env.JOBSPY_HOURS_OLD ?? 72`) still
applies — so the true default recency window stays 72h unless a container
operator has overridden `JOBSPY_HOURS_OLD`. This spec does not change that
default; "3 months / wide search" in the UI means "don't add my own cap,"
not "override the operator's 72h env default." This nuance should be called
out in the UI copy for the "3 months" option if it risks confusing users who
expect a truly uncapped search — flagged for implementation-time judgment,
not a blocking issue.

### 5. API surface

- `orchestrator/src/server/api/routes/pipeline.ts`: add
  `postedWithinDays: z.union([z.literal(1), z.literal(7), z.literal(30)]).nullable().optional()`
  to `runPipelineSchema`; forward into the `runPipeline()` call.
- Same shape added to `pipelineSearchPresetConfigSchema` in the same file
  (used for saved searches / AI plan validation).
- `orchestrator/src/client/api/pipeline.ts`: add
  `postedWithinDays?: number | null` to `runPipeline()`'s config param type.

### 6. UI — `/jobs/ready` search config wizard

Add a "Posted within" 4-option `AutomaticChoiceCardGroup` (Today / 7 days /
30 days / 3 months) to `AutomaticRunSettingsCard.tsx`'s existing "Advanced
search settings" accordion, alongside "Resumes tailored / Min suitability
score / Max jobs discovered." Always visible regardless of the
Fast/Balanced/Detailed/Custom search-depth preset — recency is orthogonal to
search depth, so it doesn't participate in preset auto-fill logic
(`AUTOMATIC_PRESETS`).

Threaded through:
- `AutomaticRunValues` (`automatic-run.ts`) — new field
  `postedWithinDays: number | null`.
- `DEFAULT_VALUES` in `AutomaticRunTab.tsx` — `postedWithinDays: null`.
- `applySearchConfig` — loads it from an AI plan or saved search into form
  state.
- `currentSavedSearchConfig` — serializes current form state back into
  `PipelineSearchPresetConfig` for saving/AI-request purposes.
- `usePipelineControls.startPipelineRun` → `api.runPipeline` — passes it
  through to the actual run request.

Default: `null` (3 months / wide search) — existing users see no behavior
change until they touch the new control.

### 7. AI "Generate search" integration

`orchestrator/src/server/services/pipeline-search-plan.ts`:
- Add `postedWithinDays` to `SEARCH_PLAN_SCHEMA`'s `config` properties:
  `{ type: ["number", "null"], enum: [1, 7, 30, null] }`.
- Add a normalizer (`normalizePostedWithinDays`) mirroring the existing
  `clampNumber`/`normalizeWorkplaceTypes` style: accepts `1`, `7`, `30`, or
  `null`; anything else falls back to `currentConfig.postedWithinDays ??
  null`.
- Add to `buildPrompt()`'s rules list: *"If the user mentions a recency
  requirement (e.g. 'posted today', 'this week', 'last 7 days', 'last
  month', 'last 30 days', 'last 3 months'), set postedWithinDays to the
  closest bucket: today→1, this week/7 days→7, this month/30 days→30, 3
  months or broader/no mention→null. Do not invent a recency preference the
  user didn't state — leave postedWithinDays unset (keep current value) if
  they didn't mention timing."*
- Add to `normalizePipelineSearchPlanConfig()`'s config-building block.

Because `applySearchConfig` already round-trips the entire
`PipelineSearchPresetConfig` into form state, wiring step 6 is sufficient
for the AI-set value to reach the UI automatically — no separate glue code
needed between the AI response and the form.

## Data flow (end to end)

```
User picks "7 days" in UI (or AI plan infers it from prompt)
  → AutomaticRunValues.postedWithinDays = 7
  → usePipelineControls.startPipelineRun()
  → api.runPipeline({ ..., postedWithinDays: 7 })
  → POST /api/pipeline/run  (validated by runPipelineSchema)
  → runPipeline(config) in pipeline/orchestrator.ts
  → mergedConfig.postedWithinDays = 7
  → discoverJobsStep({ mergedConfig, ... })
  → runSettings.jobspyHoursOld = "168"
  → context.settings.jobspyHoursOld = "168"  (passed to every extractor manifest.run())
  → extractors/jobspy/manifest.ts reads it, passes hoursOld: 168 to runJobSpy()
  → extractors/jobspy/src/run.ts spawns scrape_jobs.py with JOBSPY_HOURS_OLD=168
  → scrape_jobs.py passes hours_old=168 to jobspy's scrape_jobs() for linkedin/indeed/glassdoor
  → JobSpy filters results server-side at each job board before returning
```

Other 8 extractor manifests receive the same `context.settings` bag but
never read `jobspyHoursOld` — unaffected.

## Error handling

- Invalid/out-of-range `postedWithinDays` from the client or AI response
  normalizes to `null` (wide search) rather than erroring — consistent with
  every other field in `normalizePipelineSearchPlanConfig`.
- `jobspyHoursOld` parse failure in the manifest (e.g. corrupted setting
  string) falls back to `undefined` (no filter), never throws — matches
  existing `jobspyResultsWanted` parse pattern in the same file.

## Testing

- `extractors/jobspy/tests/manifest.test.ts`: assert `hoursOld` passed to
  `runJobSpy()` for each bucket (24/168/720) and omitted (`undefined`) when
  `jobspyHoursOld` is absent.
- `orchestrator/src/server/pipeline/steps/discovery.test.ts` (or wherever
  discover-jobs tests live): assert `runSettings.jobspyHoursOld` is
  correctly derived from `mergedConfig.postedWithinDays` for each bucket
  and absent for `null`.
- `orchestrator/src/server/services/pipeline-search-plan.test.ts`:
  normalization of `postedWithinDays` from AI response — valid buckets pass
  through, invalid values fall back to current config, `null` preserved.
- `orchestrator/src/server/api/routes/pipeline.test.ts`: `runPipelineSchema`
  accepts `1`/`7`/`30`/`null`/omitted, rejects other numbers.
- Client: `AutomaticRunTab.test.tsx` — default value, `applySearchConfig`
  round-trip, `currentSavedSearchConfig` serialization include the new
  field.

## Open items for implementation-time judgment

- Exact UI copy for the "3 months" option (see the default-value note in
  §4) — should briefly clarify it means "no additional cap," not "capped at
  90 days," to avoid confusion with the operator-configurable
  `JOBSPY_HOURS_OLD` env default.
- Whether `postedWithinDays` should also appear in the "Your search" plain-English
  preview panel (`Search`/`Location`/`Arrangement`/`Ranking`/`Coverage` summary
  block shown in the wizard) — recommended yes, for consistency with how other
  filters are surfaced there, but left as a small implementation detail.
