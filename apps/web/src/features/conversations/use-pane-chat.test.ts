import { createConversationsClient } from "@sigo/conversations/client";
import {
  ChannelResponseSchema,
  ConversationsService,
  createProto,
  type ChannelResponse,
} from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { environmentClient } from "../environment/environment-api.ts";
import { getConversationsClient } from "./conversations-channel-registry.ts";
import { PANE_VIEW_STORED, shownView, usePaneChat } from "./use-pane-chat.ts";

vi.mock("../desktop/use-desktop-bridge.ts", () => ({ useDesktopBridge: () => undefined }));
vi.mock("./conversations-channel-registry.ts", () => ({ getConversationsClient: vi.fn() }));

const frame = (init: Record<string, unknown>): ChannelResponse =>
  createProto(ChannelResponseSchema, init as never);

async function pendingRpc() {
  return serveTestRpc((server) => {
    server.handleBidiStream(ConversationsService.method.channel, async function* (requests) {
      for await (const _requests of requests) yield* [];
    });
  });
}

test("new agent panes default to terminal on Web and Desktop, and each pane remembers its own view", () => {
  const client = environmentClient({ via: "local", environmentId: "env" });
  const mount = (terminalId: string, agent = "codex") => {
    const reference = { environmentId: "env", coreId: "core", terminalId };
    return renderHook(
      (app: string) => usePaneChat(client, reference, true, app, `${terminalId}:view`),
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
  const reference = { environmentId: "env", coreId: "core", terminalId: "t-codex-manual" };
  const pane = renderHook(() =>
    usePaneChat(client, reference, true, "codex", "t-codex-manual:view"),
  );
  expect(pane.result.current.available).toBe(true);
  expect(pane.result.current.view).toBe("terminal");
});

test("Antigravity exposes the Chat switcher for hand-typed terminals and defaults to Terminal on Web/Desktop", async () => {
  const rpc = await pendingRpc();
  vi.mocked(getConversationsClient).mockReturnValue(createConversationsClient({ rpc }));
  const client = environmentClient({ via: "local", environmentId: "env" });
  const reference = { environmentId: "env", coreId: "core", terminalId: "t-agy" };
  const pane = renderHook(() => usePaneChat(client, reference, true, "antigravity", "t-agy:view"));
  expect(pane.result.current.available).toBe(true);
  expect(pane.result.current.view).toBe("terminal");
  act(() => pane.result.current.setView("chat"));
  expect(pane.result.current.view).toBe("chat");
  pane.unmount();
  vi.mocked(getConversationsClient).mockReset();
});

test("connecting only while a client opens the conversation, not while Chat cannot follow the terminal", async () => {
  // A channel that never answers keeps the conversation loading.
  const rpc = await pendingRpc();
  vi.mocked(getConversationsClient).mockReturnValue(createConversationsClient({ rpc }));
  const client = environmentClient({ via: "local", environmentId: "env" });
  const reference = { environmentId: "env", coreId: "core", terminalId: "c1" };
  const pane = renderHook(
    (live: boolean) => usePaneChat(client, reference, live, "claude-code", "c1:view"),
    { initialProps: true },
  );
  act(() => pane.result.current.setView("chat"));
  expect(pane.result.current.conversation.status).toBe("loading");
  expect(pane.result.current.connecting).toBe(true);
  // The Computer went offline: nothing connects, though the state still reads `loading`.
  pane.rerender(false);
  expect(pane.result.current.conversation.status).toBe("loading");
  expect(pane.result.current.connecting).toBe(false);
  pane.unmount();
  vi.mocked(getConversationsClient).mockReset();
});

test("Needs-the-terminal detour returns to Chat when cleared, while manual switches stay in Terminal (SIGO-1035)", async () => {
  const push: { current?: (frame: ChannelResponse) => void } = {};
  let subId = 0;
  const rpc = await serveTestRpc((server) => {
    server.handleBidiStream(ConversationsService.method.channel, async function* (requests) {
      const queue: ChannelResponse[] = [];
      let wake: (() => void) | undefined;
      let done = false;
      const emit = (frame: ChannelResponse) => {
        queue.push(frame);
        wake?.();
        wake = undefined;
      };
      push.current = emit;
      void (async () => {
        for await (const request of requests) {
          if (request.payload.case === "open") {
            subId = request.id;
            emit(
              frame({
                id: request.id,
                payload: {
                  case: "opened",
                  value: {
                    conversationId: "c-detour",
                    entries: [],
                    more: false,
                    refusesImages: false,
                    configFollows: false,
                  },
                },
              }),
            );
          } else if (request.payload.case === "close") {
            done = true;
            wake?.();
          }
        }
        done = true;
        wake?.();
      })().catch(() => undefined);
      while (true) {
        if (queue.length > 0) {
          yield queue.shift()!;
          continue;
        }
        if (done) return;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    });
  });
  const convClient = createConversationsClient({ rpc });
  vi.mocked(getConversationsClient).mockReturnValue(convClient);
  const client = environmentClient({ via: "local", environmentId: "env" });
  const reference = { environmentId: "env", coreId: "core", terminalId: "t-detour" };
  const pane = renderHook(() => usePaneChat(client, reference, true, "codex", "t-detour:view"));

  // Switch into Chat view and open the conversation.
  act(() => pane.result.current.setView("chat"));
  await vi.waitFor(() => expect(pane.result.current.conversation.status).toBe("open"));
  expect(subId).toBeGreaterThan(0);

  // Host daemon signals NeedsTerminal (update_prompt).
  act(() => {
    push.current!(
      frame({
        id: subId,
        payload: { case: "needsTerminal", value: { active: true, reason: 2 } },
      }),
    );
  });
  expect(pane.result.current.view).toBe("chat");
  await vi.waitFor(() =>
    expect(
      pane.result.current.conversation.status === "open" &&
        pane.result.current.conversation.needsTerminal,
    ).toEqual({ reason: "update_prompt" }),
  );

  // Clicking "Open in terminal" on the Needs-the-terminal banner switches to Terminal as a detour.
  act(() => pane.result.current.openTerminalForNeedsTerminal());
  expect(pane.result.current.view).toBe("terminal");

  // Once the terminal screen returns to normal input, the pane automatically returns to Chat!
  act(() => {
    push.current!(
      frame({
        id: subId,
        payload: { case: "needsTerminal", value: { active: false } },
      }),
    );
  });
  await vi.waitFor(() => expect(pane.result.current.view).toBe("chat"));

  // A subsequent NeedsTerminal episode does NOT auto-switch away from Chat without user action.
  act(() => {
    push.current!(
      frame({
        id: subId,
        payload: { case: "needsTerminal", value: { active: true, reason: 3 } },
      }),
    );
  });
  await vi.waitFor(() =>
    expect(
      pane.result.current.conversation.status === "open" &&
        pane.result.current.conversation.needsTerminal,
    ).toEqual({ reason: "trust_dialog" }),
  );
  expect(pane.result.current.view).toBe("chat");

  // Manual switch to Terminal clears detour and NEVER auto-returns to Chat when NeedsTerminal clears.
  act(() => pane.result.current.setView("terminal"));
  expect(pane.result.current.view).toBe("terminal");
  act(() => {
    push.current!(
      frame({
        id: subId,
        payload: { case: "needsTerminal", value: { active: false } },
      }),
    );
  });
  await vi.waitFor(() =>
    expect(
      pane.result.current.conversation.status === "open"
        ? pane.result.current.conversation.needsTerminal
        : undefined,
    ).toBe(undefined),
  );
  expect(pane.result.current.view).toBe("terminal");

  pane.unmount();
  convClient.dispose();
  vi.mocked(getConversationsClient).mockReset();
});
