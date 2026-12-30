import type { BotModelReadiness } from "@sigo/bots/contract";
import { codingPlanTarget, type ModelAccessOverviewResponse } from "@sigo/model-access/contract";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, test, vi } from "vitest";

import { BotModelFix } from "./bot-model-fix-card.tsx";
import { NewBotModelRows } from "./new-bot-model-row.tsx";

vi.mock("./model-access-api.ts", () => ({
  useModelAccessOverview: () => ({
    data: { credentials: [{ id: "cred-1", provider: "anthropic" }] },
  }),
}));

const startSignIn = vi.fn();
vi.mock("./use-coding-plan-sign-in.ts", () => ({
  useCodingPlanSignIn: () => ({ pending: false, start: startSignIn }),
}));

const detect = vi.fn();
vi.mock("./use-discovery-refresh.ts", () => ({
  useDiscoveryRefreshOnMount: () => detect(),
}));

const signIn: BotModelReadiness = {
  state: "sign_in_required",
  codingPlan: "codex",
  fix: { kind: "sign_in", codingPlan: "codex", command: "codex login" },
  checkedAt: 1,
};

const rejectedKey: BotModelReadiness = {
  state: "credential_rejected",
  credentialId: "cred-1",
  fix: { kind: "replace_key", credentialId: "cred-1" },
  checkedAt: 1,
};

function fix(readiness: BotModelReadiness) {
  const calls = { onOpenModelSettings: vi.fn(), onReplaceKey: vi.fn() };
  const { container } = render(
    <BotModelFix
      environmentId="env-1"
      botId="bot-1"
      botName="Iris"
      runtime="local"
      readiness={readiness}
      {...calls}
    />,
  );
  return { container, ...calls };
}

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("Bot model readiness in the conversation of a Bot (decision 0122)", () => {
  test("a rejected key names the provider, and leads to its replacement or to another model", () => {
    const { onOpenModelSettings, onReplaceKey } = fix(rejectedKey);
    expect(screen.getByRole("status", { name: "Anthropic rejected the key" })).toBeVisible();
    press("Replace key");
    expect(onReplaceKey).toHaveBeenCalledExactlyOnceWith("cred-1");
    expect(onOpenModelSettings).not.toHaveBeenCalled();
    press("Use another model");
    expect(onOpenModelSettings).toHaveBeenCalledOnce();
  });

  test("a key without credit opens the billing page of its provider, or another model", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { onOpenModelSettings } = fix({
      state: "limit_reached",
      credentialId: "cred-1",
      fix: {
        kind: "add_credit",
        credentialId: "cred-1",
        providerName: "Anthropic",
        billingUrl: "https://console.anthropic.com/settings/billing",
      },
      checkedAt: 1,
    });
    expect(screen.getByRole("status", { name: "Anthropic has no credit left" })).toBeVisible();
    press("Add credit");
    expect(open).toHaveBeenCalledExactlyOnceWith(
      "https://console.anthropic.com/settings/billing",
      "_blank",
      "noopener,noreferrer",
    );
    press("Use another model");
    expect(onOpenModelSettings).toHaveBeenCalledOnce();
  });

  test("Sign in opens the sign-in terminal of the coding plan", () => {
    fix(signIn);
    press("Sign in");
    expect(startSignIn).toHaveBeenCalledWith("codex");
  });

  test("Ready shows no card", () => {
    expect(fix({ state: "ready", fix: null, checkedAt: 1 }).container).toBeEmptyDOMElement();
  });
});

describe("Model and Thinking of New Bot (DeskBotNew `state=models|thinking|noModel`)", () => {
  const overview = {
    codingPlans: (["codex", "claude-code"] as const).map((codingPlan) => ({
      codingPlan,
      displayName: codingPlan === "codex" ? "Codex" : "Claude Code",
      readiness: {
        state: codingPlan === "codex" ? "ready" : "sign_in_required",
        fix: null,
        checkedAt: 1,
      },
    })),
    codingPlanChoices: [
      {
        codingPlan: "codex",
        models: [{ value: "sol", name: "Sol", description: "Fast" }],
        efforts: [{ value: "high", name: "High", description: "For hard problems" }],
      },
    ],
    credentials: [],
    botModels: [],
  } as unknown as ModelAccessOverviewResponse;
  const codex = codingPlanTarget("codex");
  const rows = (props: Partial<ComponentProps<typeof NewBotModelRows>>) => {
    const onChange = vi.fn();
    render(
      <NewBotModelRows
        environmentId="env-1"
        overview={overview}
        brain={codex}
        onChange={onChange}
        {...props}
      />,
    );
    return onChange;
  };
  const openRow = (name: string) =>
    fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });

  test("the models stand under their plan, and a plan that needs a sign-in can be chosen too", async () => {
    const onChange = rows({});
    expect(detect).toHaveBeenCalled();
    openRow("Model: Codex \u00b7 Default");
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual([
      "DefaultWhatever Codex is set to",
      "Sol",
      "Claude CodeSign in required",
    ]);
    expect(screen.getByRole("group", { name: "Codex, Your plan" })).toBeVisible();
    expect(items[0]).toBeChecked();
    fireEvent.click(items[1]!);
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...codex, modelId: "sol" });
  });

  test("a level is chosen for the plan; a plan that is not ready has none", async () => {
    const onChange = rows({});
    openRow("Thinking: Default");
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /^High/ }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ ...codex, effort: "high" });
    cleanup();
    rows({ brain: codingPlanTarget("claude-code") });
    expect(screen.getByRole("button", { name: "Model: Claude Code" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /^Thinking/ })).toBeNull();
  });

  test("without any plan or key there is nothing to choose", () => {
    rows({ overview: undefined, brain: undefined });
    expect(screen.getByRole("button", { name: "Model: nothing yet" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /^Thinking/ })).toBeNull();
  });
});
