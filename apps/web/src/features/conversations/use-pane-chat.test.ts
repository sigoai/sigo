import { createConversationsClient } from "@sigo/conversations/client";
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { environmentClient } from "../environment/environment-api.ts";
import { getConversationsClient } from "./conversations-channel-registry.ts";
import { missingChatSource, PANE_VIEW_STORED, shownView, usePaneChat } from "./use-pane-chat.ts";

vi.mock("../desktop/use-desktop-bridge.ts", () => ({ useDesktopBridge: () => undefined }));
vi.mock("./conversations-channel-registry.ts", () => ({ getConversationsClient: vi.fn() }));

test("new agent panes inherit the last view choice and existing panes keep their own", () => {
  const client = environmentClient({ via: "local", environmentId: "env" });
  const mount = (address: string, agent = "codex") => {
    const reference = { environmentId: "env", coreId: "core", address };
    return renderHook(
      (app: string) => usePaneChat(client, reference, true, app, true, `${address}:view`),
      { initialProps: agent },
    );
  };
  const first = mount("t1");
  expect(first.result.current.view).toBe("terminal");
  act(() => first.result.current.setView("chat"));
  const shell = mount("t2", "shell");
  expect(shell.result.current.view).toBe("terminal");
  act(() => shell.result.current.setView("terminal"));
  const second = mount("t3", "");
  expect(second.result.current.view).toBe("terminal");
  second.rerender("codex");
  expect(second.result.current.view).toBe("chat");

  // A command that opens the terminal does not choose a default for other panes.
  act(() => second.result.current.openTerminal());
  expect(second.result.current.view).toBe("terminal");
  const third = mount("t4", "claude-code");
  expect(third.result.current.view).toBe("chat");
  act(() => third.result.current.setView("terminal"));
  expect(mount("t5", "agy").result.current.view).toBe("terminal");
  first.rerender("codex");
  expect(first.result.current.view).toBe("chat");
  first.unmount();
  expect(mount("t1").result.current.view).toBe("chat");
});

test("Chat source: matches the raw `claude-code` app core reports, not the `claude` display label", () => {
  // Regression: comparing against "claude" kept Chat disabled for real Claude panes.
  expect(missingChatSource("claude-code", false)).toBeUndefined();
  expect(missingChatSource("claude", false)).toBe("unsupported_agent");
  expect(missingChatSource(null, false)).toBe("not_agent_terminal");
  expect(missingChatSource(undefined, false)).toBe("not_agent_terminal");
});

test("Chat source: Codex only when Sigo launched it with the Chat hook", () => {
  expect(missingChatSource("codex", true)).toBeUndefined();
  expect(missingChatSource("codex", false)).toBe("not_launched_by_sigo");
});

test("Chat source: Antigravity only through the Chat bridge Sigo launched", () => {
  expect(missingChatSource("agy", true)).toBeUndefined();
  expect(missingChatSource("agy", false)).toBe("not_launched_by_sigo");
  // Antigravity's own TUI reports `antigravity`; nothing names its conversation.
  expect(missingChatSource("antigravity", false)).toBe("not_launched_by_sigo");
});

test("without a saved choice, a Chat bridge opens in Chat and other agents in Terminal", () => {
  const nothingStored = 0;
  expect(shownView(nothingStored, "agy", true)).toBe("chat");
  expect(shownView(nothingStored, "claude-code", true)).toBe("terminal");
  expect(shownView(PANE_VIEW_STORED.terminal, "agy", true)).toBe("terminal");
  expect(shownView(PANE_VIEW_STORED.chat, "claude-code", true)).toBe("chat");
  expect(shownView(PANE_VIEW_STORED.chat, "claude-code", false)).toBe("terminal");
});

test("connecting only while a client opens the conversation, not while Chat cannot follow the terminal", () => {
  // A channel that never opens keeps the conversation loading.
  vi.mocked(getConversationsClient).mockReturnValue(
    createConversationsClient({ connect: () => new Promise(() => undefined) }),
  );
  const client = environmentClient({ via: "local", environmentId: "env" });
  const reference = { environmentId: "env", coreId: "core", address: "c1" };
  const pane = renderHook(
    (live: boolean) => usePaneChat(client, reference, live, "claude-code", false, "c1:view"),
    { initialProps: true },
  );
  act(() => pane.result.current.setView("chat"));
  expect(pane.result.current.conversation.status).toBe("loading");
  expect(pane.result.current.connecting).toBe(true);
  // The Computer went offline: nothing connects, though the state still reads `loading`.
  pane.rerender(false);
  expect(pane.result.current.conversation.status).toBe("loading");
  expect(pane.result.current.connecting).toBe(false);
  vi.mocked(getConversationsClient).mockReset();
});
