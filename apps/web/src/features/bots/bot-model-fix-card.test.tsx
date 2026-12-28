import type { BotModelReadiness } from "@sigo/bots/contract";
import type {
  CodingPlanReadiness,
  ModelAccessOverviewResponse,
  ModelReadiness,
} from "@sigo/model-access/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { BotModelFix } from "./bot-model-fix-card.tsx";
import { NewBotModelRow, newBotModelChoices } from "./new-bot-model-row.tsx";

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

describe("Model of New Bot (DeskBotNew `state=models|noModel`)", () => {
  function plan(
    codingPlan: CodingPlanReadiness["codingPlan"],
    displayName: string,
    state: ModelReadiness["state"],
  ): CodingPlanReadiness {
    return { codingPlan, displayName, readiness: { state, fix: null, checkedAt: 1 } };
  }
  const overview = (codingPlans: readonly CodingPlanReadiness[]) =>
    ({ codingPlans, credentials: [], botModels: [] }) as unknown as ModelAccessOverviewResponse;

  test("the ready plans come first, and one that needs a sign-in can be chosen too", async () => {
    const onChoose = vi.fn();
    const choices = newBotModelChoices(
      overview([
        plan("claude-code", "Claude Code", "sign_in_required"),
        plan("codex", "Codex", "ready"),
      ]),
    );
    render(
      <NewBotModelRow
        environmentId="env-1"
        choices={choices}
        chosen={choices[0]}
        onChoose={onChoose}
      />,
    );
    expect(detect).toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("button", { name: "Model: Codex" }), { key: "Enter" });
    const items = await screen.findAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual([
      "CodexYour plan",
      "Claude CodeSign in required",
    ]);
    expect(items[0]).toBeChecked();
    fireEvent.click(items[1]!);
    expect(onChoose).toHaveBeenCalledExactlyOnceWith("plan:claude-code");
  });

  test("without any plan or key there is nothing to choose", () => {
    render(
      <NewBotModelRow
        environmentId="env-1"
        choices={newBotModelChoices(undefined)}
        chosen={undefined}
        onChoose={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Model: nothing yet" })).toBeDisabled();
  });
});
