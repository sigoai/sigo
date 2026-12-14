import type { BotModelReadiness } from "@sigo/bots/contract";
import type { CodingPlanReadiness, ModelReadiness } from "@sigo/model-access/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { BotModelFix, BotReadinessStatus } from "./bot-model-fix-card.tsx";
import { NewBotModelRow } from "./new-bot-model-row.tsx";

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

function plan(
  codingPlan: CodingPlanReadiness["codingPlan"],
  displayName: string,
  state: ModelReadiness["state"],
): CodingPlanReadiness {
  return { codingPlan, displayName, readiness: { state, fix: null, checkedAt: 1 } };
}

describe("Bot model readiness in the Bot session (decision 0122)", () => {
  test("the header stays quiet while Ready and names any other readiness", () => {
    const { rerender } = render(
      <BotReadinessStatus readiness={{ state: "ready", fix: null, checkedAt: 1 }} />,
    );
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<BotReadinessStatus readiness={signIn} />);
    expect(screen.getByRole("status")).toHaveTextContent("Sign in required");
  });

  test("the fix card for a rejected key names the provider and opens model settings", () => {
    const onOpenModelSettings = vi.fn();
    render(
      <BotModelFix
        environmentId="env-1"
        botId="bot-1"
        botName="Iris"
        runtime="local"
        readiness={{
          state: "credential_rejected",
          credentialId: "cred-1",
          fix: { kind: "replace_key", credentialId: "cred-1" },
          checkedAt: 1,
        }}
        onOpenModelSettings={onOpenModelSettings}
      />,
    );
    expect(screen.getByRole("status", { name: "Anthropic rejected Iris's API key" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose another model" }));
    expect(onOpenModelSettings).toHaveBeenCalledTimes(2);
  });

  test("the fix card for an out-of-credit key links to the provider billing page and offers another model", () => {
    const onOpenModelSettings = vi.fn();
    const outOfCreditReadiness: BotModelReadiness = {
      state: "limit_reached",
      credentialId: "cred-1",
      fix: {
        kind: "add_credit",
        credentialId: "cred-1",
        providerName: "Anthropic",
        billingUrl: "https://console.anthropic.com/settings/billing",
      },
      checkedAt: 1,
    };
    const { rerender } = render(<BotReadinessStatus readiness={outOfCreditReadiness} />);
    expect(screen.getByRole("status")).toHaveTextContent("Out of credit");

    rerender(
      <BotModelFix
        environmentId="env-1"
        botId="bot-1"
        botName="Iris"
        runtime="local"
        readiness={outOfCreditReadiness}
        onOpenModelSettings={onOpenModelSettings}
      />,
    );
    expect(
      screen.getByRole("status", { name: "Iris paused: your Anthropic account is out of credit" }),
    ).toBeVisible();
    const addCreditLink = screen.getByRole("link", { name: "Add credit" });
    expect(addCreditLink).toHaveAttribute("href", "https://console.anthropic.com/settings/billing");
    expect(addCreditLink).toHaveAttribute("target", "_blank");
    fireEvent.click(screen.getByRole("button", { name: "Choose another model" }));
    expect(onOpenModelSettings).toHaveBeenCalledTimes(1);
  });

  test("Replace key invokes onReplaceKey when supplied", () => {
    const onReplaceKey = vi.fn();
    const onOpenModelSettings = vi.fn();
    render(
      <BotModelFix
        environmentId="env-1"
        botId="bot-1"
        botName="Iris"
        runtime="local"
        readiness={{
          state: "credential_rejected",
          credentialId: "cred-1",
          fix: { kind: "replace_key", credentialId: "cred-1" },
          checkedAt: 1,
        }}
        onOpenModelSettings={onOpenModelSettings}
        onReplaceKey={onReplaceKey}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    expect(onReplaceKey).toHaveBeenCalledWith("cred-1");
    expect(onOpenModelSettings).not.toHaveBeenCalled();
  });

  test("Sign in opens the coding plan's sign-in terminal", () => {
    render(
      <BotModelFix
        environmentId="env-1"
        botId="bot-1"
        botName="Iris"
        runtime="local"
        readiness={signIn}
        onOpenModelSettings={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(startSignIn).toHaveBeenCalledWith("codex");
  });

  test("Ready shows no fix card", () => {
    const { container } = render(
      <BotModelFix
        environmentId="env-1"
        botId="bot-1"
        botName="Iris"
        runtime="local"
        readiness={{ state: "ready", fix: null, checkedAt: 1 }}
        onOpenModelSettings={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("New Bot `Bot model` line (DeskBotNew model axis)", () => {
  const plans = [
    plan("claude-code", "Claude Code", "sign_in_required"),
    plan("codex", "Codex", "ready"),
    plan("antigravity", "Antigravity", "not_found"),
  ];

  test("shows the automatically picked coding plan and lets the owner choose another", () => {
    const onChoose = vi.fn();
    render(
      <NewBotModelRow
        environmentId="env-1"
        codingPlans={plans}
        autoPicked={plans[1]}
        chosen={null}
        computerLabel="MacBook Pro"
        onChoose={onChoose}
      />,
    );
    expect(detect).toHaveBeenCalled();
    expect(screen.getByText("Codex")).toBeVisible();
    expect(screen.getByText("Coding plan · Ready · picked automatically")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    fireEvent.click(screen.getByRole("radio", { name: "Claude Code · Sign in required" }));
    expect(onChoose).toHaveBeenCalledWith("claude-code");
  });

  test("says no model is ready when nothing is signed in", () => {
    render(
      <NewBotModelRow
        environmentId="env-1"
        codingPlans={plans.filter((candidate) => candidate.codingPlan !== "codex")}
        autoPicked={undefined}
        chosen={null}
        computerLabel="MacBook Pro"
        onChoose={vi.fn()}
      />,
    );
    expect(screen.getByText("No model ready")).toBeVisible();
    expect(
      screen.getByText("Nothing is signed in on MacBook Pro. You can connect one after Create."),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Choose…" })).toBeVisible();
  });
});
