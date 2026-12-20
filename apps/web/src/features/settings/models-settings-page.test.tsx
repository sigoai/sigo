// @vitest-environment jsdom
import { codingPlanTarget, type ModelCredentialSummary } from "@sigo/model-access/contract";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AddProviderDisconnectStep } from "../bots/add-provider/disconnect-step.tsx";
import { AddProviderManageStep } from "../bots/add-provider/manage-step.tsx";
import { buildRowsForComputer } from "./models-settings-page.tsx";
import { ModelsSettingsPageView, type ModelsComputerSectionView } from "./models-settings-view.tsx";

const SAMPLE_CREDENTIAL: ModelCredentialSummary = {
  id: "cred_anth",
  environmentId: "env_local",
  provider: "anthropic",
  mode: "byok_api",
  keyLast4: "4f2a",
  status: "ok",
  checkedAt: 1_750_000_000_000,
  protocol: "anthropic-messages",
  createdAt: 1_750_000_000_000,
  updatedAt: 1_750_000_000_000,
};

describe("ModelsSettingsPageView (DeskModels, SIGO-805)", () => {
  it("renders empty state with 4 quick picks and Add provider action", () => {
    const onQuickPick = vi.fn();
    const onOpenAddProvider = vi.fn();
    render(
      <ModelsSettingsPageView
        isEmpty
        computers={[]}
        onOpenAddProvider={onOpenAddProvider}
        onQuickPick={onQuickPick}
        onSelectRow={vi.fn()}
        onRowAction={vi.fn()}
      />,
    );

    expect(screen.getByText("Connect a model so your Bots can answer")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Claude Code" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Codex" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Anthropic key" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "OpenRouter key" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Anthropic key" }));
    expect(onQuickPick).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "api_key", id: "anthropic" }),
    );

    const add = screen.getByRole("button", { name: "Add provider…" });
    expect(add.getAttribute("aria-haspopup")).toBe("dialog");
    fireEvent.click(add);
    expect(onOpenAddProvider).toHaveBeenCalledTimes(1);
  });

  it("leads with Needs attention: provider, computer, problem, who it affects, and one fix", () => {
    const onSelectRow = vi.fn();
    const onRowAction = vi.fn();
    const computers: readonly ModelsComputerSectionView[] = [
      {
        environmentId: "env_local",
        name: "leendeMacBook-Pro",
        tag: "This computer",
        isCloud: false,
        online: true,
        bareMessage: "Nothing connected yet",
        rows: [
          {
            id: "plan:codex",
            kind: "coding_plan",
            markId: "openai",
            name: "Codex",
            detail: "Coding plan",
            usedBy: "Used by Juno",
            codingPlan: "codex",
          },
          {
            id: "plan:claude-code",
            kind: "coding_plan",
            markId: "anthropic",
            name: "Claude Code",
            detail: "Coding plan",
            usedBy: "",
            problem: {
              tone: "attention",
              state: "Signed out",
              short: "Signed out",
              impact: "no Bot uses it yet",
              loud: false,
            },
            action: { kind: "sign_in", label: "Sign in" },
            codingPlan: "claude-code",
          },
          {
            id: "cred:cred_anth",
            kind: "api_key",
            markId: "anthropic",
            name: "Anthropic",
            detail: "API key · ••••4f2a",
            usedBy: "Used by Iris, Atlas",
            problem: {
              tone: "danger",
              state: "Key rejected 5 min ago",
              short: "Key rejected",
              impact: "Iris and Atlas can't answer",
              loud: true,
            },
            action: { kind: "replace_key", label: "Replace key" },
            credentialId: "cred_anth",
            providerId: "anthropic",
          },
        ],
      },
      {
        environmentId: "env_off",
        name: "BackupMac",
        tag: "Offline",
        isCloud: false,
        online: false,
        bareMessage: "Its providers show up when it's back online",
        rows: [],
      },
    ];

    render(
      <ModelsSettingsPageView
        isEmpty={false}
        computers={computers}
        onOpenAddProvider={vi.fn()}
        onQuickPick={vi.fn()}
        onSelectRow={onSelectRow}
        onRowAction={onRowAction}
      />,
    );

    expect(screen.getByText("Keys and sign-ins stay on the computer you add them on")).toBeTruthy();
    const sections = document.querySelectorAll("section");
    const attention = screen.getByRole("region", { name: "Needs attention" });
    // Needs attention comes before every computer.
    expect(sections[0]).toBe(attention);
    const attentionRows = attention.querySelectorAll('[data-slot="models-attention-row"]');
    expect(attentionRows).toHaveLength(1);
    expect(attention.textContent).toContain("Anthropicon leendeMacBook-Pro");
    expect(attention.textContent).toContain("Key rejected 5 min ago · Iris and Atlas can't answer");
    // A signed-out plan no Bot uses is not a warning: it stays in the list with its Sign in.
    expect(attention.textContent).not.toContain("Claude Code");

    fireEvent.click(within(attention).getByRole("button", { name: "Replace key" }));
    expect(onRowAction).toHaveBeenCalledWith(
      "env_local",
      expect.objectContaining({ credentialId: "cred_anth" }),
      expect.objectContaining({ kind: "replace_key" }),
    );

    const local = screen.getByRole("region", { name: "leendeMacBook-Pro" });
    expect(local.textContent).toContain("This computer");
    // In the list a provider with a problem keeps only its short state; the fix sits above.
    const anthropic = local.querySelector('[data-provider-id="anthropic"]');
    expect(anthropic?.textContent).toContain("Key rejected");
    expect(anthropic?.textContent).not.toContain("5 min ago");
    expect(anthropic?.textContent).toContain("Used by Iris, Atlas");
    expect(within(local).queryByRole("button", { name: "Replace key" })).toBeNull();
    const claude = local.querySelector('[data-provider-id="claude-code"]');
    expect(claude?.textContent).toContain("Signed out · no Bot uses it yet");
    fireEvent.click(within(local).getByRole("button", { name: "Sign in" }));
    expect(onRowAction).toHaveBeenCalledWith(
      "env_local",
      expect.objectContaining({ codingPlan: "claude-code" }),
      expect.objectContaining({ kind: "sign_in" }),
    );
    expect(local.querySelector('[data-provider-id="codex"]')?.textContent).toContain(
      "CodexCoding planUsed by Juno",
    );

    // Only API key rows open Manage, so only they carry the trigger.
    const triggers = local.querySelectorAll<HTMLButtonElement>(
      '[data-slot="models-provider-row-trigger"]',
    );
    expect(triggers).toHaveLength(1);
    fireEvent.click(triggers[0]!);
    expect(onSelectRow).toHaveBeenCalledWith(
      "env_local",
      expect.objectContaining({ credentialId: "cred_anth" }),
    );

    // An offline computer is its heading and one line; only the online one offers Add provider.
    const offline = screen.getByRole("region", { name: "BackupMac" });
    expect(offline.textContent).toContain("Offline");
    expect(offline.textContent).toContain("Its providers show up when it's back online");
    expect(screen.getAllByRole("button", { name: "Add provider" })).toHaveLength(1);
  });

  it("is only the inventory when nothing is wrong", () => {
    render(
      <ModelsSettingsPageView
        isEmpty={false}
        computers={[
          {
            environmentId: "env_cloud",
            name: "Cloud computer",
            tag: "",
            isCloud: true,
            online: true,
            bareMessage: "Nothing connected yet. Bots on the cloud computer need a key added here",
            rows: [],
          },
        ]}
        onOpenAddProvider={vi.fn()}
        onQuickPick={vi.fn()}
        onSelectRow={vi.fn()}
        onRowAction={vi.fn()}
      />,
    );
    expect(screen.queryByRole("region", { name: "Needs attention" })).toBeNull();
    expect(
      screen.getByText("Nothing connected yet. Bots on the cloud computer need a key added here"),
    ).toBeTruthy();
  });

  it("shows one checking row while loading, without sections or the footnote", () => {
    render(
      <ModelsSettingsPageView
        isEmpty={false}
        computers={[]}
        loading
        onOpenAddProvider={vi.fn()}
        onQuickPick={vi.fn()}
        onSelectRow={vi.fn()}
        onRowAction={vi.fn()}
      />,
    );

    expect(screen.getByRole("status").textContent).toContain("Checking connected models");
    expect(screen.queryByRole("button", { name: "Add provider" })).toBeNull();
  });

  it("replaces the list with one error row whose Try again retries", () => {
    const onRetry = vi.fn();
    render(
      <ModelsSettingsPageView
        isEmpty
        computers={[]}
        errorMessage="Couldn't load models for this computer"
        onRetry={onRetry}
        onOpenAddProvider={vi.fn()}
        onQuickPick={vi.fn()}
        onSelectRow={vi.fn()}
        onRowAction={vi.fn()}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Couldn't load models for this computer");
    expect(alert.textContent).toContain("Check that it's online, then try again");
    expect(screen.queryByText("Connect a model so your Bots can answer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("buildRowsForComputer (who a problem affects, decision 0165)", () => {
  const NOW = 1_750_000_300_000;
  const rejected: ModelCredentialSummary = {
    ...SAMPLE_CREDENTIAL,
    status: "invalid_key",
    checkedAt: NOW - 5 * 60_000,
  };
  const keyTarget = {
    mode: "byok_api" as const,
    provider: "anthropic",
    modelId: "claude-sonnet",
    credentialId: "cred_anth",
  };

  it("names the Bots that can't answer, keeps a fine key to its detail, and quiets an unused signed-out plan", () => {
    const rows = buildRowsForComputer({
      overview: {
        environmentId: "env_local",
        credentials: [rejected, { ...SAMPLE_CREDENTIAL, id: "cred_ok", keyLast4: "91d0" }],
        detectedClis: [],
        quotaWindows: [],
        codingPlans: [
          {
            codingPlan: "claude-code",
            displayName: "Claude Code",
            readiness: {
              state: "sign_in_required",
              fix: { kind: "sign_in", codingPlan: "claude-code", command: "claude" },
              checkedAt: NOW,
            },
          },
        ],
        botModels: [
          { botId: "bot_iris", brain: keyTarget, routineCheap: keyTarget, updatedAt: NOW },
          { botId: "bot_atlas", brain: keyTarget, routineCheap: keyTarget, updatedAt: NOW },
        ],
      },
      botNameById: new Map([
        ["bot_iris", "Iris"],
        ["bot_atlas", "Atlas"],
      ]),
      balanceByCredentialId: new Map([
        [
          "cred_ok",
          {
            credentialId: "cred_ok",
            provider: "anthropic",
            status: "available",
            formatted: "$12.40 left",
          },
        ],
      ]),
      now: NOW,
    });

    const [plan, bad, ok] = rows;
    expect(plan).toMatchObject({
      name: "Claude Code",
      usedBy: "",
      problem: { state: "Signed out", impact: "no Bot uses it yet", loud: false },
      action: { kind: "sign_in" },
    });
    expect(bad).toMatchObject({
      usedBy: "Used by Atlas, Iris",
      problem: {
        tone: "danger",
        state: "Key rejected 5 min ago",
        short: "Key rejected",
        impact: "Atlas and Iris can't answer",
        loud: true,
      },
      action: { kind: "replace_key", label: "Replace key" },
    });
    expect(ok).toMatchObject({ detail: "API key · ••••91d0 · $12.40 left", usedBy: "" });
    expect(ok?.problem).toBeUndefined();
  });
});

describe("AddProvider manage and disconnect steps (SIGO-805)", () => {
  it("renders manage step facts and invokes Disconnect, Check again, and Replace key callbacks", () => {
    const onOpenDisconnect = vi.fn();
    const onCheckAgain = vi.fn();
    const onOpenReplace = vi.fn();
    render(
      <AddProviderManageStep
        credential={SAMPLE_CREDENTIAL}
        computerName="leendeMacBook-Pro"
        usedByBotNames={["Iris", "Atlas"]}
        now={1_750_000_120_000}
        onDisconnect={onOpenDisconnect}
        onCheckAgain={onCheckAgain}
        onReplaceKey={onOpenReplace}
      />,
    );

    expect(screen.getByText("Working · checked 2 min ago")).toBeTruthy();
    expect(screen.getByText("••••4f2a")).toBeTruthy();
    expect(screen.getByText("leendeMacBook-Pro · encrypted")).toBeTruthy();
    expect(screen.getByText("api.anthropic.com")).toBeTruthy();
    expect(screen.getByText("Iris, Atlas")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Check usage" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    expect(onOpenDisconnect).toHaveBeenCalledTimes(1);
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
    expect(onOpenReplace).toHaveBeenCalledTimes(1);
  });

  it("disables disconnect confirmation when Bots use the key and no replacement is chosen", () => {
    const onConfirmDisconnect = vi.fn();
    const replacementOptions = [
      {
        key: "plan:codex",
        label: "Codex · coding plan",
        tone: "done" as const,
        target: codingPlanTarget("codex"),
      },
    ];
    const { rerender } = render(
      <AddProviderDisconnectStep
        providerName="Anthropic"
        computerName="leendeMacBook-Pro"
        affectedBotNames={["Iris", "Atlas"]}
        replacementOptions={replacementOptions}
        selectedTarget={null}
        onSelectReplacement={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={onConfirmDisconnect}
      />,
    );

    const confirmBtn = screen.getByRole("button", { name: "Disconnect Anthropic" });
    expect((confirmBtn as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <AddProviderDisconnectStep
        providerName="Anthropic"
        computerName="leendeMacBook-Pro"
        affectedBotNames={["Iris", "Atlas"]}
        replacementOptions={replacementOptions}
        selectedTarget={codingPlanTarget("codex")}
        onSelectReplacement={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={onConfirmDisconnect}
      />,
    );

    const enabledBtn = screen.getByRole("button", { name: "Disconnect Anthropic" });
    expect((enabledBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(enabledBtn);
    expect(onConfirmDisconnect).toHaveBeenCalledTimes(1);
  });
});
