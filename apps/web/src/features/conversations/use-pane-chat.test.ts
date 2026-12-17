import {
  createConversationsClient,
  type ConversationsTransportEvents,
} from "@sigo/conversations/client";
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { environmentClient } from "../environment/environment-api.ts";
import { getConversationsClient } from "./conversations-channel-registry.ts";
import { PANE_VIEW_STORED, shownView, usePaneChat } from "./use-pane-chat.ts";

vi.mock("../desktop/use-desktop-bridge.ts", () => ({ useDesktopBridge: () => undefined }));
vi.mock("./conversations-channel-registry.ts", () => ({ getConversationsClient: vi.fn() }));

test("new agent panes default to terminal on Web and Desktop, and each pane remembers its own view", () => {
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
  expect(first.result.current.view).toBe("chat");

  // Switching one pane to Chat never overrides newly opened agent panes on Web or Desktop.
  const second = mount("t2", "claude-code");
  expect(second.result.current.view).toBe("terminal");
  const third = mount("t3", "");
  expect(third.result.current.view).toBe("terminal");
  third.rerender("codex");
  expect(third.result.current.view).toBe("terminal");

  // Switching back to terminal in one pane leaves other panes untouched.
  act(() => second.result.current.setView("chat"));
  act(() => second.result.current.openTerminal());
  expect(second.result.current.view).toBe("terminal");
  expect(first.result.current.view).toBe("chat");

  // Remounting a pane restores its own saved view on this device.
  first.unmount();
  expect(mount("t1").result.current.view).toBe("chat");
  second.unmount();
  expect(mount("t2", "claude-code").result.current.view).toBe("terminal");
});

test("without a saved choice, Web and Desktop default to Terminal regardless of agent", () => {
  const nothingStored = 0;
  expect(shownView(nothingStored, true)).toBe("terminal");
  expect(shownView(PANE_VIEW_STORED.terminal, true)).toBe("terminal");
  expect(shownView(PANE_VIEW_STORED.chat, true)).toBe("chat");
  expect(shownView(PANE_VIEW_STORED.chat, false)).toBe("terminal");
});

test("hand-typed Codex without a Sigo launch hook still offers the Chat switcher", () => {
  const client = environmentClient({ via: "local", environmentId: "env" });
  const reference = { environmentId: "env", coreId: "core", address: "t-codex-manual" };
  const pane = renderHook(() =>
    usePaneChat(client, reference, true, "codex", false, "t-codex-manual:view"),
  );
  expect(pane.result.current.available).toBe(true);
  expect(pane.result.current.view).toBe("terminal");
});

test("Antigravity exposes the Chat switcher for hand-typed terminals and defaults to Terminal on Web/Desktop", () => {
  vi.mocked(getConversationsClient).mockReturnValue(
    createConversationsClient({ connect: () => new Promise(() => undefined) }),
  );
  const client = environmentClient({ via: "local", environmentId: "env" });
  const reference = { environmentId: "env", coreId: "core", address: "t-agy" };
  const pane = renderHook(() =>
    usePaneChat(client, reference, true, "antigravity", false, "t-agy:view"),
  );
  expect(pane.result.current.available).toBe(true);
  expect(pane.result.current.view).toBe("terminal");
  act(() => pane.result.current.setView("chat"));
  expect(pane.result.current.view).toBe("chat");
  vi.mocked(getConversationsClient).mockReset();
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

test("Needs-the-terminal detour returns to Chat when cleared, while manual switches stay in Terminal (SIGO-1035)", async () => {
  const events: { current?: ConversationsTransportEvents } = {};
  let subId = 0;
  const convClient = createConversationsClient({
    connect: (next) => {
      events.current = next;
      queueMicrotask(() => next.open());
      return {
        send: (bytes) => {
          const frame = JSON.parse(new TextDecoder().decode(bytes)) as { id: number; op: string };
          if (frame.op === "open") {
            subId = frame.id;
            next.message(
              JSON.stringify({
                id: frame.id,
                op: "opened",
                conversationId: "c-detour",
                entries: [],
              }),
            );
          }
        },
        close: () => undefined,
      };
    },
  });
  vi.mocked(getConversationsClient).mockReturnValue(convClient);
  const client = environmentClient({ via: "local", environmentId: "env" });
  const reference = { environmentId: "env", coreId: "core", address: "t-detour" };
  const pane = renderHook(() =>
    usePaneChat(client, reference, true, "codex", false, "t-detour:view"),
  );

  // Switch into Chat view and open the conversation.
  act(() => pane.result.current.setView("chat"));
  await vi.waitFor(() => expect(pane.result.current.conversation.status).toBe("open"));

  // Host daemon signals NeedsTerminal (update_prompt).
  act(() => {
    events.current!.message(
      JSON.stringify({ id: subId, op: "needs_terminal", active: true, reason: "update_prompt" }),
    );
  });
  expect(pane.result.current.view).toBe("chat");
  expect(
    pane.result.current.conversation.status === "open" &&
      pane.result.current.conversation.needsTerminal,
  ).toEqual({ reason: "update_prompt" });

  // Clicking "Open in terminal" on the Needs-the-terminal banner switches to Terminal as a detour.
  act(() => pane.result.current.openTerminalForNeedsTerminal());
  expect(pane.result.current.view).toBe("terminal");

  // Once the terminal screen returns to normal input, the pane automatically returns to Chat!
  act(() => {
    events.current!.message(JSON.stringify({ id: subId, op: "needs_terminal", active: false }));
  });
  await vi.waitFor(() => expect(pane.result.current.view).toBe("chat"));

  // A subsequent NeedsTerminal episode does NOT auto-switch away from Chat without user action.
  act(() => {
    events.current!.message(
      JSON.stringify({ id: subId, op: "needs_terminal", active: true, reason: "trust_dialog" }),
    );
  });
  expect(pane.result.current.view).toBe("chat");

  // Manual switch to Terminal clears detour and NEVER auto-returns to Chat when NeedsTerminal clears.
  act(() => pane.result.current.setView("terminal"));
  expect(pane.result.current.view).toBe("terminal");
  act(() => {
    events.current!.message(JSON.stringify({ id: subId, op: "needs_terminal", active: false }));
  });
  expect(pane.result.current.view).toBe("terminal");

  pane.unmount();
  convClient.dispose();
  vi.mocked(getConversationsClient).mockReset();
});
