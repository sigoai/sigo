// @vitest-environment jsdom
import { codingPlanTarget, type ModelCredentialSummary } from "@sigo/model-access/contract";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AddProviderDisconnectStep } from "../bots/add-provider/disconnect-step.tsx";
import { AddProviderManageStep } from "../bots/add-provider/manage-step.tsx";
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

    fireEvent.click(screen.getByRole("button", { name: "Add provider" }));
    expect(onOpenAddProvider).toHaveBeenCalledTimes(1);
  });

  it("renders online and offline computers, repair actions, and omits Add provider on offline computers", () => {
    const onSelectRow = vi.fn();
    const onRowAction = vi.fn();
    const computers: readonly ModelsComputerSectionView[] = [
      {
        environmentId: "env_local",
        displayName: "This computer · MacBook",
        online: true,
        bareMessage: "Nothing connected yet.",
        rows: [
          {
            id: "cred:cred_anth",
            kind: "api_key",
            markId: "anthropic",
            name: "Anthropic",
            kindLabel: "API key",
            statusLabel: "Key rejected 5 min ago · ••••4f2a",
            tone: "danger",
            meta: "Used by Iris, Atlas",
            action: { kind: "replace_key", label: "Replace key" },
            credentialId: "cred_anth",
            providerId: "anthropic",
          },
        ],
      },
      {
        environmentId: "env_off",
        displayName: "BackupMac · offline",
        online: false,
        bareMessage: "Offline. Its providers show when it reconnects.",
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

    // Only the online computer gets an Add provider button.
    expect(screen.getAllByRole("button", { name: "Add provider" })).toHaveLength(1);
    expect(screen.getByText("Offline. Its providers show when it reconnects.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Replace key" }));
    expect(onRowAction).toHaveBeenCalledWith(
      "env_local",
      expect.objectContaining({ credentialId: "cred_anth" }),
      expect.objectContaining({ kind: "replace_key" }),
    );

    const rowTrigger = document.querySelector<HTMLButtonElement>(
      '[data-slot="models-provider-row-trigger"]',
    );
    expect(rowTrigger).toBeTruthy();
    if (rowTrigger) fireEvent.click(rowTrigger);
    expect(onSelectRow).toHaveBeenCalledWith(
      "env_local",
      expect.objectContaining({ credentialId: "cred_anth" }),
    );
    // Kind and status share the second line (decision 0140).
    expect(screen.getByText("Key rejected 5 min ago · ••••4f2a")).toBeTruthy();
    expect(screen.getByText(/API key ·/)).toBeTruthy();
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
    expect(screen.queryByText(/Each Bot picks its model/)).toBeNull();
  });

  it("replaces the list with one error row whose Try again retries", () => {
    const onRetry = vi.fn();
    render(
      <ModelsSettingsPageView
        isEmpty
        computers={[]}
        errorMessage="Couldn't load models for this computer."
        onRetry={onRetry}
        onOpenAddProvider={vi.fn()}
        onQuickPick={vi.fn()}
        onSelectRow={vi.fn()}
        onRowAction={vi.fn()}
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Couldn't load models for this computer.");
    expect(alert.textContent).toContain("Check that it is online, then try again.");
    expect(screen.queryByText("Connect a model so your Bots can answer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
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
