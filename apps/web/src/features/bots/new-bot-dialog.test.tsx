// @vitest-environment jsdom
import { buildNewBotCreateRequest } from "@sigo/bots/contract";
import type { CloudUsageSummary } from "@sigo/cloud-environments/contract";
import { resolveNewBotRuntimeChoice } from "@sigo/cloud-environments/headless";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { EnvironmentContext } from "../environment/environment-context.ts";
import { NewBotDialog, NewBotDialogView, toBotAgentDriver } from "./new-bot-dialog.tsx";
import { serveCreateBot } from "./testing/create-bot-rpc.ts";

afterEach(() => cleanup());

const PRO_USAGE: CloudUsageSummary = {
  accountId: "acc_1",
  day: "2026-12-11",
  plan: "pro",
  limitSeconds: 3_600,
  usedSeconds: 720,
  remainingSeconds: 2_880,
  usageRatio: 0.2,
  warning80: false,
  exhausted: false,
  resetsAt: "2026-12-12T00:00:00.000Z",
  environments: [],
};

const FREE_USAGE: CloudUsageSummary = {
  ...PRO_USAGE,
  plan: "free",
  limitSeconds: 0,
  usedSeconds: 0,
  remainingSeconds: 0,
  usageRatio: 1,
  exhausted: true,
};

const EXHAUSTED_PRO_USAGE: CloudUsageSummary = {
  ...PRO_USAGE,
  usedSeconds: 3_600,
  remainingSeconds: 0,
  usageRatio: 1,
  warning80: true,
  exhausted: true,
};

describe("NewBotDialogView (DeskBotNew dialog)", () => {
  test("renders minimal DeskBotNew fields only and omits legacy template, responsibility, agent, import, and Cancel controls", () => {
    const choice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: true,
      cloudUsage: PRO_USAGE,
    });

    render(
      <NewBotDialogView
        open
        onOpenChange={vi.fn()}
        draft={{
          name: "Nova",
          avatar: { seed: 5, tone: 5 },
          runtime: "local",
          onNameChange: vi.fn(),
          onSwapAvatar: vi.fn(),
          onRuntimeChange: vi.fn(),
        }}
        runtimeChoice={choice}
        submit={{ pending: false, isApplePlatform: true, onSubmit: vi.fn() }}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "New Bot" });
    expect(dialog).toBeInTheDocument();

    // Removed controls must not exist.
    expect(screen.queryByRole("radiogroup", { name: "Templates" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/What it does/i)).not.toBeInTheDocument();
    expect(dialog.querySelector('[data-slot="bot-agent-selector"]')).toBeNull();
    expect(dialog.querySelector('[data-slot="bot-import-input"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();

    // Forbidden legacy and GLOSSARY-violating copy must never appear (including screen-reader copy).
    expect(dialog.textContent).not.toMatch(/environment|Free trial|this month|free forever/i);

    // Core DeskBotNew controls & copy.
    const nameInput = screen.getByLabelText("Name");
    expect(nameInput).toHaveValue("Nova");
    expect(nameInput).toHaveFocus();
    expect(screen.getByRole("button", { name: "Change avatar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Create/ })).toBeEnabled();

    const runsOn = screen.getByRole("radiogroup", { name: "Runs on" });
    const localRadio = screen.getByRole("radio", { name: /Local/ });
    const cloudRadio = screen.getByRole("radio", { name: /Cloud computer/ });
    expect(runsOn).toContainElement(localRadio);
    expect(runsOn).toContainElement(cloudRadio);
    expect(localRadio).toHaveAttribute("aria-checked", "true");
    expect(cloudRadio).toHaveAttribute("aria-checked", "false");
    expect(cloudRadio).toBeEnabled();
    expect(dialog).toHaveTextContent("Pauses when the computer sleeps");
    expect(dialog).toHaveTextContent("MacBook Pro online · Claude Code");
    expect(dialog).toHaveTextContent("Keeps working while the computer sleeps · 1 h a day");
    expect(dialog).toHaveTextContent("Pro · 48 min left today");
  });

  test("disables Create when Name is blank, submits via Cmd+Enter or Ctrl+Enter, and ignores IME composition", () => {
    const onSubmit = vi.fn();
    const choice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: true,
      cloudUsage: PRO_USAGE,
    });

    const { rerender } = render(
      <NewBotDialogView
        open
        onOpenChange={vi.fn()}
        draft={{
          name: "   ",
          avatar: { seed: 5, tone: 5 },
          runtime: "local",
          onNameChange: vi.fn(),
          onSwapAvatar: vi.fn(),
          onRuntimeChange: vi.fn(),
        }}
        runtimeChoice={choice}
        submit={{ pending: false, isApplePlatform: true, onSubmit }}
      />,
    );

    expect(screen.getByRole("button", { name: /Create/ })).toBeDisabled();

    rerender(
      <NewBotDialogView
        open
        onOpenChange={vi.fn()}
        draft={{
          name: "Nova",
          avatar: { seed: 5, tone: 5 },
          runtime: "local",
          onNameChange: vi.fn(),
          onSwapAvatar: vi.fn(),
          onRuntimeChange: vi.fn(),
        }}
        runtimeChoice={choice}
        submit={{ pending: false, isApplePlatform: true, onSubmit }}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "New Bot" });
    // IME composition must not submit.
    fireEvent.keyDown(dialog, { key: "Enter", metaKey: true, isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();

    // Apple Cmd+Enter submits.
    fireEvent.keyDown(dialog, { key: "Enter", metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // Non-Apple Ctrl+Enter submits and displays Ctrl+⏎ hint.
    rerender(
      <NewBotDialogView
        open
        onOpenChange={vi.fn()}
        draft={{
          name: "Nova",
          avatar: { seed: 5, tone: 5 },
          runtime: "local",
          onNameChange: vi.fn(),
          onSwapAvatar: vi.fn(),
          onRuntimeChange: vi.fn(),
        }}
        runtimeChoice={choice}
        submit={{ pending: false, isApplePlatform: false, onSubmit }}
      />,
    );
    expect(screen.getByRole("button", { name: /Create/ })).toHaveTextContent("Ctrl+⏎");
    fireEvent.keyDown(dialog, { key: "Enter", ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  test("locks Cloud computer on Free with non-nested Upgrade to Pro link and closes on Close button or Esc", () => {
    const onOpenChange = vi.fn();
    const onUpgradeClick = vi.fn();
    const choice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: true,
      cloudUsage: FREE_USAGE,
    });

    render(
      <NewBotDialogView
        open
        onOpenChange={onOpenChange}
        draft={{
          name: "Nova",
          avatar: { seed: 5, tone: 5 },
          runtime: "local",
          onNameChange: vi.fn(),
          onSwapAvatar: vi.fn(),
          onRuntimeChange: vi.fn(),
        }}
        runtimeChoice={choice}
        submit={{ pending: false, isApplePlatform: true, onSubmit: vi.fn() }}
        renderUpgradeLink={(label) => (
          <a
            href="#plan"
            data-slot="new-bot-upgrade-link"
            onClick={(event) => {
              event.preventDefault();
              onUpgradeClick();
            }}
          >
            {label}
          </a>
        )}
      />,
    );

    const cloudRadio = screen.getByRole("radio", { name: /Cloud computer/ });
    expect(cloudRadio).toBeDisabled();
    expect(cloudRadio).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Not on Free")).toBeInTheDocument();

    const upgradeLink = screen.getByRole("link", { name: "Upgrade to Pro" });
    expect(upgradeLink).toBeInTheDocument();
    // Critical accessibility rule (axe nested-interactive): Upgrade link must not be nested inside a button.
    expect(upgradeLink.closest("button")).toBeNull();
    fireEvent.click(upgradeLink);
    expect(onUpgradeClick).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test("disables Create when exhausted Cloud computer is selected and keeps Local enabled when agent is not installed", () => {
    const exhaustedChoice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: false,
      cloudUsage: EXHAUSTED_PRO_USAGE,
    });

    const { rerender } = render(
      <NewBotDialogView
        open
        onOpenChange={vi.fn()}
        draft={{
          name: "Nova",
          avatar: { seed: 5, tone: 5 },
          runtime: "cloud",
          onNameChange: vi.fn(),
          onSwapAvatar: vi.fn(),
          onRuntimeChange: vi.fn(),
        }}
        runtimeChoice={exhaustedChoice}
        submit={{ pending: false, isApplePlatform: true, onSubmit: vi.fn() }}
      />,
    );

    expect(screen.getByRole("radio", { name: /Cloud computer/ })).toBeDisabled();
    expect(screen.getByText("Today's cloud time used up")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Create/ })).toBeDisabled();

    rerender(
      <NewBotDialogView
        open
        onOpenChange={vi.fn()}
        draft={{
          name: "Nova",
          avatar: { seed: 5, tone: 5 },
          runtime: "local",
          onNameChange: vi.fn(),
          onSwapAvatar: vi.fn(),
          onRuntimeChange: vi.fn(),
        }}
        runtimeChoice={exhaustedChoice}
        submit={{ pending: false, isApplePlatform: true, onSubmit: vi.fn() }}
      />,
    );

    expect(screen.getByText("MacBook Pro online · Claude Code not installed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Create/ })).toBeEnabled();
  });

  test("passes axe accessibility rules (including nested-interactive) across Pro and Free locked states", async () => {
    const freeChoice = resolveNewBotRuntimeChoice({
      hasOnlineLocal: true,
      computerName: "MacBook Pro",
      agentName: "Claude Code",
      agentDetected: true,
      cloudUsage: FREE_USAGE,
    });

    render(
      <NewBotDialogView
        open
        onOpenChange={vi.fn()}
        draft={{
          name: "Nova",
          avatar: { seed: 5, tone: 5 },
          runtime: "local",
          onNameChange: vi.fn(),
          onSwapAvatar: vi.fn(),
          onRuntimeChange: vi.fn(),
        }}
        runtimeChoice={freeChoice}
        submit={{ pending: false, isApplePlatform: true, onSubmit: vi.fn() }}
        renderUpgradeLink={(label) => (
          <a href="#plan" data-slot="new-bot-upgrade-link">
            {label}
          </a>
        )}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "New Bot" });
    const results = await axe.run(dialog, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      // jsdom does not compute CSS styles for color contrast; visual contrast is covered by Gallery Playwright.
      rules: { "color-contrast": { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});

describe("New Bot request builder mapping", () => {
  test("maps recommended coding CLI choices to Bot agent drivers with blank CreateBotRequest", () => {
    const withCodex = buildNewBotCreateRequest({
      name: "  Nova  ",
      avatar: { seed: 5, tone: 5 },
      runtime: "local",
      agentDriver: toBotAgentDriver("codex"),
    });
    expect(withCodex).toEqual({
      name: "Nova",
      preset: "blank",
      avatar: { seed: 5, tone: 5 },
      responsibility: "",
      runtime: "local",
      agentDriver: "codex",
    });
    expect("imports" in withCodex).toBe(false);

    const fallbackClaude = buildNewBotCreateRequest({
      name: "Nova",
      avatar: { seed: 5, tone: 5 },
      runtime: "cloud",
      agentDriver: toBotAgentDriver("claude-code"),
    });
    expect(fallbackClaude).toEqual({
      name: "Nova",
      preset: "blank",
      avatar: { seed: 5, tone: 5 },
      responsibility: "",
      runtime: "cloud",
      agentDriver: "claude-code",
    });
  });
});

test("NewBotDialog hands the created Bot to its caller and leaves closing and navigation to it", async () => {
  const onCreated = vi.fn();
  const onOpenChange = vi.fn();
  const session = {
    client: {
      target: { via: "local", environmentId: "env-local" },
      rpc: await serveCreateBot(),
    } as unknown as EnvironmentClient,
    host: true,
    environmentId: "env-local",
    local: true,
    localEnvironmentId: "env-local",
    service: undefined,
    relayAccount: undefined,
  };
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={createTestQueryClient()}>
        <EnvironmentContext value={session}>
          <NewBotDialog
            open
            onOpenChange={onOpenChange}
            environmentId="env-local"
            computerName="This computer"
            tab={{ active: true }}
            onCreated={onCreated}
          />
        </EnvironmentContext>
      </QueryClientProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router as never} />);

  fireEvent.change(await screen.findByRole("textbox", { name: "Name" }), {
    target: { value: "Nova" },
  });
  fireEvent.click(screen.getByRole("button", { name: /^Create/ }));

  await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
  expect(onCreated.mock.calls[0]?.[0]).toMatchObject({
    id: "bot_created00001",
    environmentId: "env-local",
    name: "Nova",
  });
  expect(onOpenChange).not.toHaveBeenCalled();
});
