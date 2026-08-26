import type { UpdateSettingsInput } from "@shared/settings-schema.js";
import { fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { FormProvider, useForm } from "react-hook-form";
import { describe, expect, it, vi } from "vitest";
import { Accordion } from "@/components/ui/accordion";
import { ScoringSettingsSection } from "./ScoringSettingsSection";

vi.mock("@/components/ui/select", () => {
  const SelectContext = React.createContext<{
    onValueChange?: (value: string) => void;
  } | null>(null);

  const Select = ({
    children,
    value,
    onValueChange,
  }: {
    children: React.ReactNode;
    value?: string;
    onValueChange?: (value: string) => void;
  }) => {
    return (
      <SelectContext.Provider value={{ onValueChange }}>
        <div>
          <input readOnly value={value ?? ""} aria-label="select-value" />
          {children}
        </div>
      </SelectContext.Provider>
    );
  };

  const SelectContent = ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  );
  const SelectItem = ({
    value,
    children,
  }: {
    value: string;
    children: React.ReactNode;
  }) => {
    const context = React.useContext(SelectContext);

    return (
      <button type="button" onClick={() => context?.onValueChange?.(value)}>
        {children}
      </button>
    );
  };
  const SelectTrigger = ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" role="combobox" aria-expanded="false" {...props}>
      {children}
    </button>
  );
  const SelectValue = () => null;

  return {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
  };
});

const ScoringSettingsHarness = () => {
  const methods = useForm<UpdateSettingsInput>({
    defaultValues: {
      penalizeMissingSalary: null,
      missingSalaryPenalty: null,
      autoSkipScoreThreshold: null,
      blockedCompanyKeywords: [],
      scoringProvider: null,
      n8nScoringWebhookUrl: "",
      n8nScoringTimeoutMs: null,
    },
  });

  return (
    <FormProvider {...methods}>
      <Accordion type="multiple" defaultValue={["scoring"]}>
        <ScoringSettingsSection
          values={{
            penalizeMissingSalary: { effective: false, default: false },
            missingSalaryPenalty: { effective: 10, default: 10 },
            autoSkipScoreThreshold: { effective: null, default: null },
            blockedCompanyKeywords: { effective: [], default: [] },
            scoringProvider: { effective: "in_process", default: "in_process" },
            n8nScoringWebhookUrl: { effective: "", default: "" },
            n8nScoringTimeoutMs: { effective: 120000, default: 120000 },
          }}
          isLoading={false}
          isSaving={false}
        />
      </Accordion>
    </FormProvider>
  );
};

describe("ScoringSettingsSection", () => {
  it("renders the scoring provider selector defaulting to in_process", () => {
    render(<ScoringSettingsHarness />);

    expect(screen.getByText("Scoring Provider")).toBeInTheDocument();
    expect(screen.getByLabelText("select-value")).toHaveValue("in_process");
    expect(
      screen.getByText(
        "Effective: In-process (built-in LLM) | Default: In-process (built-in LLM)",
      ),
    ).toBeInTheDocument();
  });

  it("hides the n8n webhook fields when the provider is in_process", () => {
    render(<ScoringSettingsHarness />);

    expect(screen.queryByLabelText("n8n Webhook URL")).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText("n8n Scoring Timeout (ms)"),
    ).not.toBeInTheDocument();
  });

  it("reveals the n8n webhook fields when n8n is selected", () => {
    render(<ScoringSettingsHarness />);

    fireEvent.click(screen.getByRole("button", { name: "n8n webhook" }));

    expect(screen.getByLabelText("select-value")).toHaveValue("n8n");
    expect(screen.getByLabelText("n8n Webhook URL")).toBeInTheDocument();
    expect(
      screen.getByLabelText("n8n Scoring Timeout (ms)"),
    ).toBeInTheDocument();
  });

  it("updates the webhook URL and timeout fields as the user types", () => {
    render(<ScoringSettingsHarness />);

    fireEvent.click(screen.getByRole("button", { name: "n8n webhook" }));

    const urlInput = screen.getByLabelText(
      "n8n Webhook URL",
    ) as HTMLInputElement;
    fireEvent.change(urlInput, {
      target: { value: "https://n8n.example.com/webhook/score" },
    });
    expect(urlInput).toHaveValue("https://n8n.example.com/webhook/score");

    const timeoutInput = screen.getByLabelText(
      "n8n Scoring Timeout (ms)",
    ) as HTMLInputElement;
    fireEvent.change(timeoutInput, {
      target: { value: "30000", valueAsNumber: 30000 },
    });
    expect(timeoutInput).toHaveValue(30000);
  });

  it("clamps the n8n timeout to the 5000-600000 range", () => {
    render(<ScoringSettingsHarness />);

    fireEvent.click(screen.getByRole("button", { name: "n8n webhook" }));

    const timeoutInput = screen.getByLabelText(
      "n8n Scoring Timeout (ms)",
    ) as HTMLInputElement;

    fireEvent.change(timeoutInput, {
      target: { value: "999999999", valueAsNumber: 999999999 },
    });
    expect(timeoutInput).toHaveValue(600000);

    fireEvent.change(timeoutInput, {
      target: { value: "1", valueAsNumber: 1 },
    });
    expect(timeoutInput).toHaveValue(5000);
  });

  it("still renders the existing scoring rules fields", () => {
    render(<ScoringSettingsHarness />);

    expect(screen.getByText("Scoring Settings")).toBeInTheDocument();
    expect(screen.getByText("Penalize Missing Salary")).toBeInTheDocument();
    expect(screen.getByText("Blocked Company Keywords")).toBeInTheDocument();
  });
});
