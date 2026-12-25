import { createTestQueryClient } from "@sigo/state/testing";
import { NO_INBOX_MARK, type InboxEntry } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  EnvironmentContext,
  resolveEnvironmentSession,
} from "../environment/environment-context.ts";
import { useTerminalInboxEntry } from "../inbox/use-terminal-inbox-entry.ts";
import { PeekProvider } from "../peek/peek-slot.tsx";
import { AgentTerminalPane } from "./agent-terminal-pane.tsx";

// The conversation never connects here (jsdom has no Worker); tooling/tests/web-chat.spec.ts covers it on a real core.

const watching = vi.hoisted(() => vi.fn());
vi.mock("@sigo/conversations/headless", async (original) => {
  const real = await original<typeof import("@sigo/conversations/headless")>();
  const useChat: typeof real.useChat = (chat, rows) => {
    watching(rows);
    return real.useChat(chat, rows);
  };
  return { ...real, useChat };
});
vi.mock("../inbox/use-terminal-inbox-entry.ts", () => ({ useTerminalInboxEntry: vi.fn() }));

const environmentId = "computer-1";
const reference = { environmentId, coreId: "core-1", terminalId: "t1" };

function report(agent: string | null): InboxEntry {
  return {
    reference,
    createdAt: 1,
    group: "idle",
    state: "idle",
    title: "zsh",
    agent,
    kind: null,
    message: null,
    progress: null,
    since: 1,
    turn: 1,
    parent: null,
    cwd: null,
    request: null,
    mark: NO_INBOX_MARK,
  };
}

function show(shown = true) {
  const session = resolveEnvironmentSession({
    service: new URL("https://service.example"),
    environmentId,
  });
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <EnvironmentContext value={session}>
        <PeekProvider>
          <AgentTerminalPane reference={reference} title="zsh" shown={shown} />
        </PeekProvider>
      </EnvironmentContext>
    </QueryClientProvider>,
  );
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

test("a terminal without an agent Chat can follow has no switch", () => {
  for (const reported of [undefined, null, report(null), report("opencode")]) {
    vi.mocked(useTerminalInboxEntry).mockReturnValue(reported);
    show();
    expect(screen.queryByRole("tablist", { name: "View" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /^Message/ })).toBeNull();
    cleanup();
  }
});

test("an agent's terminal opens as a terminal; the switch opens Chat with the message field ready", () => {
  vi.mocked(useTerminalInboxEntry).mockReturnValue(report("claude-code"));
  show();
  expect(screen.getByRole("tab", { name: "Terminal" })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
  expect(screen.getByRole("textbox", { name: "Message Claude Code" })).toHaveFocus();
  expect(screen.getByLabelText("Terminal input").closest("[inert]")).not.toBeNull();
});

test("Chat stays chosen for the terminal, also before the Inbox arrives", () => {
  vi.mocked(useTerminalInboxEntry).mockReturnValue(report("claude-code"));
  show();
  fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Message Claude Code" }), {
    target: { value: "secret draft" },
  });
  cleanup();
  expect(JSON.stringify(Object.entries(localStorage))).not.toContain("secret draft");

  vi.mocked(useTerminalInboxEntry).mockReturnValue(undefined);
  show();
  expect(screen.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
  // Leaving the page keeps what was typed, in memory.
  expect(screen.getByRole("textbox", { name: /^Message/ })).toHaveValue("secret draft");
});

test("Chat behind another tab, or in a page nobody sees, asks its computer for nothing", () => {
  vi.mocked(useTerminalInboxEntry).mockReturnValue(report("claude-code"));
  show();
  fireEvent.click(screen.getByRole("tab", { name: "Chat" }));
  expect(watching).toHaveBeenLastCalledWith(100);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(watching).toHaveBeenLastCalledWith(undefined);
  visibility.mockRestore();
  cleanup();

  show(false);
  expect(screen.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
  expect(watching).toHaveBeenLastCalledWith(undefined);
});
