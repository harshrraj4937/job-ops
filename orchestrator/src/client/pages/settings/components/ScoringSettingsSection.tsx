import { TokenizedInput } from "@client/pages/orchestrator/TokenizedInput";
import { SettingsInput } from "@client/pages/settings/components/SettingsInput";
import { SettingsSectionFrame } from "@client/pages/settings/components/SettingsSectionFrame";
import type { ScoringValues } from "@client/pages/settings/types";
import type { UpdateSettingsInput } from "@shared/settings-schema.js";
import type React from "react";
import { useState } from "react";
import { Controller, useFormContext } from "react-hook-form";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";

type ScoringSettingsSectionProps = {
  values: ScoringValues;
  isLoading: boolean;
  isSaving: boolean;
  layoutMode?: "accordion" | "panel";
};

const SCORING_PROVIDER_LABELS: Record<"in_process" | "n8n", string> = {
  in_process: "In-process (built-in LLM)",
  n8n: "n8n webhook",
};

function parseTokenizedKeywordInput(input: string): string[] {
  return input
    .split(/[\n,]/g)
    .map((value) => value.trim())
    .filter(Boolean);
}

export const ScoringSettingsSection: React.FC<ScoringSettingsSectionProps> = ({
  values,
  isLoading,
  isSaving,
  layoutMode,
}) => {
  const {
    penalizeMissingSalary,
    missingSalaryPenalty,
    autoSkipScoreThreshold,
    blockedCompanyKeywords,
    scoringProvider,
    n8nScoringWebhookUrl,
    n8nScoringTimeoutMs,
  } = values;
  const { control, watch, setValue } = useFormContext<UpdateSettingsInput>();
  const [blockedCompanyKeywordDraft, setBlockedCompanyKeywordDraft] =
    useState("");

  // Watch the current form value to conditionally show/hide penalty input
  const currentPenalizeEnabled =
    watch("penalizeMissingSalary") ?? penalizeMissingSalary.default;

  // Watch auto-skip threshold to show current value
  const currentAutoSkipThreshold = watch("autoSkipScoreThreshold");
  const blockedCompanyKeywordValues =
    watch("blockedCompanyKeywords") ?? blockedCompanyKeywords.default;

  // Watch scoring provider to conditionally show/hide the n8n webhook fields
  const currentScoringProvider =
    watch("scoringProvider") ?? scoringProvider.default;

  return (
    <SettingsSectionFrame
      mode={layoutMode}
      title="Scoring Settings"
      value="scoring"
    >
      <div className="space-y-4">
        {/* Enable penalty toggle */}
        <div className="flex items-start space-x-3">
          <Controller
            name="penalizeMissingSalary"
            control={control}
            render={({ field }) => (
              <Checkbox
                id="penalizeMissingSalary"
                checked={field.value ?? penalizeMissingSalary.default}
                onCheckedChange={(checked) => {
                  field.onChange(
                    checked === "indeterminate" ? null : checked === true,
                  );
                }}
                disabled={isLoading || isSaving}
              />
            )}
          />
          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="penalizeMissingSalary"
              className="text-sm font-medium leading-none cursor-pointer"
            >
              Penalize Missing Salary
            </label>
            <p className="text-xs text-muted-foreground">
              Reduce suitability scores for jobs that do not include salary
              information. Jobs with any salary text (including "Competitive")
              are not penalized.
            </p>
          </div>
        </div>

        {/* Penalty amount input - only shown when enabled */}
        {currentPenalizeEnabled && (
          <div className="pl-7">
            <Controller
              name="missingSalaryPenalty"
              control={control}
              render={({ field }) => (
                <SettingsInput
                  label="Penalty Amount"
                  type="number"
                  inputProps={{
                    ...field,
                    inputMode: "numeric",
                    min: 0,
                    max: 100,
                    step: 1,
                    value: field.value ?? missingSalaryPenalty.default,
                    onChange: (event) => {
                      const value = parseInt(event.target.value, 10);
                      if (Number.isNaN(value)) {
                        field.onChange(null);
                      } else {
                        field.onChange(Math.min(100, Math.max(0, value)));
                      }
                    },
                  }}
                  disabled={isLoading || isSaving}
                  helper={`Points to subtract from suitability score (0-100). Default: ${missingSalaryPenalty.default}.`}
                  current={`Effective: ${missingSalaryPenalty.effective} | Default: ${missingSalaryPenalty.default}`}
                />
              )}
            />
          </div>
        )}

        <Separator />

        {/* Auto-skip threshold input */}
        <div className="space-y-3">
          <Controller
            name="autoSkipScoreThreshold"
            control={control}
            render={({ field }) => (
              <SettingsInput
                label="Auto-skip Score Threshold"
                type="number"
                inputProps={{
                  ...field,
                  inputMode: "numeric",
                  min: 0,
                  max: 100,
                  step: 1,
                  value: field.value ?? "",
                  onChange: (event) => {
                    const value = event.target.value;
                    if (value === "" || value === null) {
                      field.onChange(null);
                    } else {
                      const parsed = parseInt(value, 10);
                      if (Number.isNaN(parsed)) {
                        field.onChange(null);
                      } else {
                        field.onChange(Math.min(100, Math.max(0, parsed)));
                      }
                    }
                  },
                  placeholder: "Disabled",
                }}
                disabled={isLoading || isSaving}
                helper="Jobs scoring below this threshold will be automatically skipped during scoring. Leave empty to disable auto-skip. (0-100)"
                current={`Effective: ${currentAutoSkipThreshold === null || currentAutoSkipThreshold === undefined ? "Disabled" : currentAutoSkipThreshold} | Default: ${autoSkipScoreThreshold.default ?? "Disabled"}`}
              />
            )}
          />
        </div>

        <div className="space-y-3">
          <label
            htmlFor="blocked-company-keywords"
            className="text-sm font-medium leading-none"
          >
            Blocked Company Keywords
          </label>
          <TokenizedInput
            id="blocked-company-keywords"
            values={blockedCompanyKeywordValues}
            draft={blockedCompanyKeywordDraft}
            parseInput={parseTokenizedKeywordInput}
            onDraftChange={setBlockedCompanyKeywordDraft}
            onValuesChange={(value) =>
              setValue("blockedCompanyKeywords", value, { shouldDirty: true })
            }
            placeholder='e.g. "recruitment", "staffing"'
            helperText="Jobs whose company name contains one of these keywords will be dropped during discovery."
            removeLabelPrefix="Remove blocked keyword"
            disabled={isLoading || isSaving}
          />
          <div className="break-words font-mono text-xs text-muted-foreground">
            Effective:{" "}
            {blockedCompanyKeywordValues.length > 0
              ? blockedCompanyKeywordValues.join(", ")
              : "None"}{" "}
            | Default:{" "}
            {blockedCompanyKeywords.default.length > 0
              ? blockedCompanyKeywords.default.join(", ")
              : "None"}
          </div>
        </div>

        <Separator />

        {/* Scoring provider selection */}
        <div className="space-y-2">
          <label
            htmlFor="scoringProvider"
            className="text-sm font-medium leading-none"
          >
            Scoring Provider
          </label>
          <Controller
            name="scoringProvider"
            control={control}
            render={({ field }) => (
              <Select
                value={field.value ?? scoringProvider.default}
                onValueChange={(value) =>
                  field.onChange(value as "in_process" | "n8n")
                }
                disabled={isLoading || isSaving}
              >
                <SelectTrigger
                  id="scoringProvider"
                  aria-label="Scoring Provider"
                >
                  <SelectValue placeholder="Select scoring provider" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="in_process">
                    {SCORING_PROVIDER_LABELS.in_process}
                  </SelectItem>
                  <SelectItem value="n8n">
                    {SCORING_PROVIDER_LABELS.n8n}
                  </SelectItem>
                </SelectContent>
              </Select>
            )}
          />
          <p className="text-xs text-muted-foreground">
            Choose whether jobs are scored by the built-in LLM pipeline or
            delegated to an external n8n workflow via webhook.
          </p>
          <div className="break-words font-mono text-xs text-muted-foreground">
            Effective: {SCORING_PROVIDER_LABELS[scoringProvider.effective]} |
            Default: {SCORING_PROVIDER_LABELS[scoringProvider.default]}
          </div>
        </div>

        {currentScoringProvider === "n8n" && (
          <div className="space-y-4 pl-7">
            <Controller
              name="n8nScoringWebhookUrl"
              control={control}
              render={({ field }) => (
                <SettingsInput
                  label="n8n Webhook URL"
                  inputProps={{
                    ...field,
                    value: field.value ?? "",
                    onChange: (event) => field.onChange(event.target.value),
                  }}
                  placeholder={n8nScoringWebhookUrl.default || "https://..."}
                  disabled={isLoading || isSaving}
                  helper={`Jobs are scored by POSTing to this URL instead of the in-process LLM. Default: ${n8nScoringWebhookUrl.default || "—"}.`}
                  current={`Effective: ${n8nScoringWebhookUrl.effective || "—"} | Default: ${n8nScoringWebhookUrl.default || "—"}`}
                />
              )}
            />

            <Controller
              name="n8nScoringTimeoutMs"
              control={control}
              render={({ field }) => (
                <SettingsInput
                  label="n8n Scoring Timeout (ms)"
                  type="number"
                  inputProps={{
                    ...field,
                    inputMode: "numeric",
                    min: 5000,
                    max: 600000,
                    step: 1000,
                    value: field.value ?? n8nScoringTimeoutMs.default,
                    onChange: (event) => {
                      const value = parseInt(event.target.value, 10);
                      if (Number.isNaN(value)) {
                        field.onChange(null);
                      } else {
                        field.onChange(Math.min(600000, Math.max(5000, value)));
                      }
                    },
                  }}
                  disabled={isLoading || isSaving}
                  helper={`Maximum time to wait for the n8n scoring webhook to respond, in milliseconds (5000-600000). Default: ${n8nScoringTimeoutMs.default}.`}
                  current={`Effective: ${n8nScoringTimeoutMs.effective} | Default: ${n8nScoringTimeoutMs.default}`}
                />
              )}
            />
          </div>
        )}

        <Separator />

        {/* Effective/Default values display */}
        <div className="grid gap-2 text-sm sm:grid-cols-2">
          <div>
            <div className="text-xs text-muted-foreground">Penalty Enabled</div>
            <div className="break-words font-mono text-xs">
              Effective: {penalizeMissingSalary.effective ? "Yes" : "No"} |
              Default: {penalizeMissingSalary.default ? "Yes" : "No"}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">Penalty Amount</div>
            <div className="break-words font-mono text-xs">
              Effective: {missingSalaryPenalty.effective} | Default:{" "}
              {missingSalaryPenalty.default}
            </div>
          </div>
          <div>
            <div className="text-xs text-muted-foreground">
              Auto-skip Threshold
            </div>
            <div className="break-words font-mono text-xs">
              Effective: {autoSkipScoreThreshold.effective ?? "Disabled"} |
              Default: {autoSkipScoreThreshold.default ?? "Disabled"}
            </div>
          </div>
        </div>
      </div>
    </SettingsSectionFrame>
  );
};
