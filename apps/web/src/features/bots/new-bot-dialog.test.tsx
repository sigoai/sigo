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
import type { ComponentProps } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { EnvironmentContext } from "../environment/environment-context.ts";
import { NewBotDialog, NewBotDialogView, toBotAgentDriver } from "./new-bot-dialog.tsx";
import { serveCreateBot } from "./testing/bots-rpc.ts";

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

const choiceFor = (cloudUsage: CloudUsageSummary) =>
  resolveNewBotRuntimeChoice({ hasOnlineLocal: true, computerName: "MacBook Pro", cloudUsage });

type ViewProps = ComponentProps<typeof NewBotDialogView>;

function dialogView({
  draft,
  submit,
  ...overrides
}: Partial<Omit<ViewProps, "draft" | "submit">> & {
  readonly draft?: Partial<ViewProps["draft"]>;
  readonly submit?: Partial<ViewProps["submit"]>;
} = {}) {
  return (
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
        ...draft,
      }}
      computer={{ name: "MacBook Pro", online: true }}
      runtimeChoice={choiceFor(PRO_USAGE)}
      submit={{ pending: false, isApplePlatform: true, onSubmit: vi.fn(), ...submit }}
      onSeePlans={vi.fn()}
      {...overrides}
    />
  );
}

/** Opens a row of the dialog (Radix opens on keyboard in jsdom). */
const openRow = (name: string) =>
  fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Enter" });

describe("NewBotDialogView (DeskBotNew dialog)", () => {
  test("asks for a name only, and one sentence says what the answered rows mean", () => {
    render(dialogView());
    const dialog = screen.getByRole("dialog", { name: "New Bot" });

    // Removed controls must not exist.
    expect(screen.queryByRole("radiogroup", { name: "Templates" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/What it does/i)).not.toBeInTheDocument();
    expect(dialog.querySelector('[data-slot="bot-agent-selector"]')).toBeNull();
    expect(dialog.querySelector('[data-slot="bot-import-input"]')).toBeNull();
    // Forbidden legacy and GLOSSARY-violating copy must never appear (including screen-reader copy).
    expect(dialog.textContent).not.toMatch(/environment|Free trial|this month|free forever/i);

    const nameInput = screen.getByLabelText("Name");
    expect(nameInput).toHaveValue("Nova");
    expect(nameInput).toHaveFocus();
    expect(screen.getByRole("button", { name: "Change avatar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Computer: MacBook Pro" })).toBeEnabled();
    expect(screen.getByText("Works while MacBook Pro is awake.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Create Bot" })).toBeEnabled();
  });

  test("an offline computer offers Cloud creation without submitting a local Bot", () => {
    const computer = { name: "MacBook Pro", online: false };
    const onSubmit = vi.fn();
    const { rerender } = render(dialogView({ computer, submit: { onSubmit } }));
    const create = screen.getByRole("button", { name: "Create Bot" });
    expect(create).toBeDisabled();
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter", metaKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
    rerender(dialogView({ computer, draft: { runtime: "cloud" }, submit: { onSubmit } }));
    expect(create).toBeEnabled();
  });

  test("Computer offers the own computer and the Cloud computer, each with what it means", () => {
    const onRuntimeChange = vi.fn();
    const { rerender } = render(dialogView({ draft: { onRuntimeChange } }));
    openRow("Computer: MacBook Pro");
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
      "MacBook ProWhile it is awake",
      "Cloud computerAlways on",
    ]);
    expect(screen.getByRole("menuitemradio", { name: /^MacBook Pro/ })).toBeChecked();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^Cloud computer/ }));
    expect(onRuntimeChange).toHaveBeenCalledExactlyOnceWith("cloud");

    rerender(dialogView({ draft: { runtime: "cloud" } }));
    expect(
      screen.getByText("Works even when your computer sleeps. Pro · 48 min left today."),
    ).toBeVisible();
  });

  test("disables Create when Name is blank, submits via Cmd+Enter or Ctrl+Enter, and ignores IME composition", () => {
    const onSubmit = vi.fn();
    const { rerender } = render(dialogView({ draft: { name: "   " }, submit: { onSubmit } }));
    const dialog = screen.getByRole("dialog", { name: "New Bot" });
    expect(screen.getByRole("button", { name: "Create Bot" })).toBeDisabled();
    fireEvent.keyDown(dialog, { key: "Enter", metaKey: true });
    expect(onSubmit).not.toHaveBeenCalled();

    rerender(dialogView({ submit: { onSubmit } }));
    // IME composition must not submit.
    fireEvent.keyDown(dialog, { key: "Enter", metaKey: true, isComposing: true });
    expect(onSubmit).not.toHaveBeenCalled();

    // Apple Cmd+Enter submits.
    fireEvent.keyDown(dialog, { key: "Enter", metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // Non-Apple Ctrl+Enter submits and displays Ctrl+⏎ hint.
    rerender(dialogView({ submit: { isApplePlatform: false, onSubmit } }));
    expect(screen.getByRole("button", { name: "Create Bot" })).toHaveTextContent("Ctrl+⏎");
    fireEvent.keyDown(dialog, { key: "Enter", ctrlKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  test("on Free the Cloud computer is locked and says why, and the plans are one press away", () => {
    const onRuntimeChange = vi.fn();
    const onSeePlans = vi.fn();
    render(
      dialogView({ runtimeChoice: choiceFor(FREE_USAGE), draft: { onRuntimeChange }, onSeePlans }),
    );
    openRow("Computer: MacBook Pro");
    const cloud = screen.getByRole("menuitemradio", { name: /^Cloud computer/ });
    expect(cloud).toHaveTextContent("Not on Free");
    expect(cloud).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(cloud);
    expect(onRuntimeChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Upgrade to Pro…" }));
    expect(onSeePlans).toHaveBeenCalledOnce();
  });

  test("Cancel and Esc close it", () => {
    const onOpenChange = vi.fn();
    render(dialogView({ onOpenChange }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onOpenChange.mock.calls).toEqual([[false], [false]]);
  });

  test("a used-up Cloud computer cannot be created on, and says why; the own computer still can", () => {
    const runtimeChoice = choiceFor(EXHAUSTED_PRO_USAGE);
    const { rerender } = render(dialogView({ runtimeChoice, draft: { runtime: "cloud" } }));
    expect(screen.getByText("Today's cloud computer time is used up.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Create Bot" })).toBeDisabled();

    rerender(dialogView({ runtimeChoice }));
    expect(screen.getByRole("button", { name: "Create Bot" })).toBeEnabled();
  });

  test("a try that made no Bot says so and can be repeated; while it runs it cannot", () => {
    const { rerender } = render(
      dialogView({ submit: { problem: "Nova was not created. Try again." } }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Nova was not created. Try again.");
    expect(screen.getByRole("button", { name: "Create Bot" })).toBeEnabled();
    rerender(dialogView({ submit: { pending: true } }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Creating…" })).toBeDisabled();
  });

  test("passes axe accessibility rules, closed and with the locked Cloud computer open", async () => {
    const check = (element: Element) =>
      axe.run(element, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
        // jsdom does not compute CSS styles for color contrast; visual contrast is covered by Gallery Playwright.
        rules: { "color-contrast": { enabled: false } },
      });
    render(dialogView({ runtimeChoice: choiceFor(FREE_USAGE) }));
    expect((await check(screen.getByRole("dialog", { name: "New Bot" }))).violations).toEqual([]);
    openRow("Computer: MacBook Pro");
    expect((await check(screen.getByRole("menu"))).violations).toEqual([]);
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
      rpc: serveCreateBot(),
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
