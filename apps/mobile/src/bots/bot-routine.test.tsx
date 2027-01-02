import type { BotDecisionCardView } from "@sigo/bots/contract";
import { RoutineWaitReason, type DaemonRpcClient } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import * as ImagePicker from "expo-image-picker";
import { act } from "react";
import { expect, it, vi } from "vitest";

import { sampleBot } from "../test/bot-chat.tsx";
import { outsideTarget } from "../test/bot-outside.ts";
import { attach, byTestID, press, render, textOf } from "../test/chat-harness.ts";
import { disk } from "../test/expo-files.ts";
import { BotRoutineDetail } from "./bot-routine-detail.tsx";

vi.mock("../ui/patterns/action-menu/ActionMenu.tsx", () => ({ ActionMenu: "ActionMenu" }));
vi.mock("react-native", async () => (await import("../test/bot-chat.tsx")).reactNativeMock());
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", async () =>
  (await import("../test/bot-chat.tsx")).safeAreaMock(),
);
vi.mock("../ui/index.ts", async () => (await import("../test/bot-chat.tsx")).uiMock());
vi.mock("../ui/patterns/menu/Menu.tsx", () => ({ Menu: "Menu" }));

const routine = {
  id: "daily",
  environmentId: "env-mac",
  botId: "iris",
  name: "Morning digest",
  instructions: "Report on changes",
  trigger: {
    trigger: { case: "schedule", value: { scheduleKind: "interval", intervalMs: 300000 } },
  },
  enabled: true,
  canEnable: true,
  version: 7,
  nextRunAt: 120000,
};
const hit = {
  id: "hit",
  botId: "iris",
  routineId: "daily",
  conversationId: "thread",
  turnId: "turn",
  triggerKind: "schedule",
  triggerSummary: "Every morning",
  createdAt: 90000,
  scheduledFor: 90000,
};
const bot = sampleBot();
function show(rpc: DaemonRpcClient) {
  const cache = createTestQueryClient();
  const target = { ...outsideTarget(bot), rpc };
  const open = vi.fn();
  const page = (online: boolean) => (
    <QueryClientProvider client={cache}>
      <BotRoutineDetail
        target={target}
        routineId="daily"
        online={online}
        now={140000}
        bot={bot}
        computer="Studio"
        cards={[]}
        onWrite={vi.fn()}
        onModel={vi.fn()}
        onOpen={open}
      />
    </QueryClientProvider>
  );
  const root = render(page(true));
  return { root, open, offline: () => act(() => root.render(page(false))) };
}
it.each([
  [{ case: "reported", value: "A change" }, "A change", false],
  [{ case: "nothingToReport", value: true }, "Nothing to report", false],
  [{ case: "working", value: true }, "Iris is working on it", true],
  [
    { case: "failed", value: { reason: "Signed out", nextStep: "Sign in again" } },
    "Sign in again",
    false,
  ],
  [{ case: "superseded", value: true }, "A newer one took its place", false],
  [{ case: "waiting", value: RoutineWaitReason.MODEL }, "Waits for a model", true],
  [{ case: "waiting", value: RoutineWaitReason.OFFLINE }, "Waits for Studio", true],
  [{ case: "waiting", value: RoutineWaitReason.PAUSED }, "Waits for Iris", true],
  [{ case: "waiting", value: RoutineWaitReason.QUOTA }, "Waits for more time", true],
  [{ case: "waiting", value: RoutineWaitReason.CAPACITY }, "Waits for its turn", true],
  [{ case: "waiting", value: RoutineWaitReason.DECISION }, "Needs you", true],
] as const)("shows %j and gates Start now", async (state, label, disabled) => {
  const { root } = show(
    createFakeRpcClient(() => ({ routines: [routine], routine, hits: [{ ...hit, state }] })),
  );
  await vi.waitFor(() => expect(textOf(root.container)).toContain(label));
  expect(Boolean(byTestID(root, "routine-start").props.disabled)).toBe(disabled);
});
it("shows what the list knows of a Routine while its history loads, and starts nothing yet", async () => {
  const { root } = show(
    createFakeRpcClient(({ method }) =>
      method === "GetRoutine" ? new Promise(() => {}) : { routines: [routine] },
    ),
  );
  await vi.waitFor(() => expect(textOf(root.container)).toContain("Report on changes"));
  expect(textOf(root.container)).not.toContain("Nothing yet");
  expect(byTestID(root, "routine-start").props.disabled).toBe(true);
});
it("starts once and opens the new conversation, then refuses new starts offline", async () => {
  let started = false;
  const call = vi.fn(({ method }: { method: string }) => {
    if (method === "RunRoutineNow") started = true;
    return {
      routines: [routine],
      routine,
      hits: started ? [{ ...hit, state: { case: "reported", value: "Hello" } }] : [],
      executed: started,
    };
  });
  const { root, open, offline } = show(createFakeRpcClient(call));
  await vi.waitFor(() => expect(textOf(root.container)).toContain("Nothing yet"));
  await press(root, "Start now");
  await vi.waitFor(() => expect(textOf(root.container)).toContain("Hello"));
  act(() => byTestID(root, "routine-hit-hit").props.onPress());
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "thread" }));
  offline();
  expect(textOf(root.container)).toContain("Computer offline");
  expect(byTestID(root, "routine-start").props.disabled).toBe(true);
  act(() => byTestID(root, "routine-start").props.onPress());
  expect(call.mock.calls.filter(([c]) => c.method === "RunRoutineNow")).toHaveLength(1);
});

vi.mock("expo-crypto", () => ({ randomUUID: () => "00000000-0000-4000-8000-000000000123" }));
vi.mock("../environment/device-label.ts", () => ({
  mobileDeviceLabel: () => ({ name: "iPhone" }),
}));
vi.mock("@expo/dom-webview", () => ({ DomWebView: "DomWebView" }));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => null }));
it("reads and replies in the original hit without sending a draft after reconnect", async () => {
  const { BotRoutineConversation } = await import("./bot-routine-conversation.tsx");
  const { createBotConversationStore } = await import("@sigo/bots/client");
  const conversation = createBotConversationStore(bot.id);
  const call = vi.fn(({ method }: { method: string }) => {
    if (method === "GetBotConversation")
      return {
        items: [
          {
            id: "answer",
            kind: "assistant_message",
            botId: "iris",
            conversationId: "thread",
            seq: 1,
            createdAt: 90000,
            payloadJson: JSON.stringify({
              turnId: "turn",
              parts: [{ id: "text", kind: "text", text: "Yesterday's changes" }],
            }),
          },
          {
            id: "activity",
            kind: "activity_summary",
            botId: "iris",
            conversationId: "thread",
            seq: 2,
            createdAt: 90001,
            payloadJson: JSON.stringify({
              turnId: "turn",
              label: "Worked for 3s",
              durationMs: 3000,
              entries: [{ kind: "memory_receipt", id: "c", after: "Ken is away", createdAt: 1 }],
            }),
          },
        ],
      };
    throw new Error("Unavailable");
  });
  const target = { ...outsideTarget(bot), rpc: createFakeRpcClient(call) };
  const cache = createTestQueryClient();
  const page = (online: boolean) => (
    <QueryClientProvider client={cache}>
      <BotRoutineConversation
        target={target}
        conversation={conversation}
        draftTarget={{
          serviceOrigin: "https://sigo.example",
          environmentId: "env-mac",
          botId: "iris",
        }}
        onChangeModel={vi.fn()}
        onStartFresh={vi.fn()}
        memory={{ documents: [], onOpen: vi.fn(), onUndo: undefined }}
        waitsFor={{ kind: "computer" }}
        bot={bot}
        computer="Studio"
        now={100000}
        cards={[]}
        online={online}
        onShow={vi.fn()}
        onAnswer={vi.fn()}
        answering={false}
        name="Morning digest"
        hit={{
          ...hit,
          triggerKind: "schedule",
          state: { kind: "reported", report: "Yesterday" },
          manual: false,
          tainted: false,
          pushSuppressedReason: null,
          finishedAt: 91000,
        }}
      />
    </QueryClientProvider>
  );
  const root = render(page(true));
  await vi.waitFor(() => expect(textOf(root.container)).toContain("Yesterday's changes"));
  expect(textOf(root.container)).toContain("Remembered: Ken is away");
  expect(byTestID(root, "chat-field-input").props.placeholder).toBe("Reply to Iris about this");
  act(() => byTestID(root, "chat-field-input").props.onChangeText("More detail"));
  act(() => root.render(page(false)));
  expect(textOf(root.container)).toContain(
    "Studio is offline. What you send waits on this iPhone.",
  );
  expect(byTestID(root, "chat-field-send").props.disabled).toBe(false);
  act(() => root.render(page(true)));
  expect(call.mock.calls.some(([c]) => c.method === "SendBotMessage")).toBe(false);
  await press(root, "Send");
  expect(call).toHaveBeenCalledWith(
    expect.objectContaining({
      method: "SendBotMessage",
      input: expect.objectContaining({
        botId: "iris",
        conversationId: "thread",
        text: "More detail",
      }),
    }),
  );
  expect(byTestID(root, "chat-field-input").props.value).toBe("");

  // The stream of the Bot's page adds to this conversation what is said in it, and nothing else.
  const said = (conversationId: string, text: string) => ({
    kind: "conversation_item" as const,
    botId: bot.id,
    conversationId,
    revision: 2,
    item: {
      kind: "assistant_message" as const,
      id: `${conversationId}_2`,
      botId: bot.id,
      conversationId,
      seq: 2,
      turnId: "turn_2",
      parts: [{ kind: "text" as const, id: "reply", text }],
      createdAt: 92000,
    },
  });
  act(() => {
    conversation.apply({
      kind: "snapshot",
      revision: 1,
      environmentId: bot.environmentId,
      bots: [bot],
      conversation: {
        bot,
        outsideConversations: [],
        documents: [],
        decisionCards: [],
        activeTurns: [],
        conversations: [],
      },
    });
    conversation.apply(said("thread", "And today's changes"));
    conversation.apply(said(bot.ownerConversationId, "Said in the Main conversation"));
  });
  expect(textOf(root.container)).toContain("Yesterday's changes");
  expect(textOf(root.container)).toContain("And today's changes");
  expect(textOf(root.container)).not.toContain("Said in the Main conversation");
  expect(textOf(root.container)).toContain("Waits for Studio. Kept on this iPhone");
  // The message outlives the page.
  act(() => root.unmount());
  const again = render(page(true));
  expect(textOf(again.container)).toContain("More detail");
  expect(textOf(again.container)).toContain("Waits for Studio. Kept on this iPhone");

  vi.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false,
    assets: [{ uri: "file:///log.png", fileName: "log.png", mimeType: "image/png" }],
  } as never);
  disk.set("file:///log.png", new Uint8Array(1));
  await attach(again, "library");
  await vi.waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "PutBotAttachment",
        input: expect.objectContaining({
          target: {
            case: "new",
            value: expect.objectContaining({ conversationId: "thread", name: "log.png" }),
          },
        }),
      }),
    ),
  );
  act(() => again.unmount());
});

it("offers to ask again for an answer that was withdrawn, and a fresh start once it is full", async () => {
  const { BotRoutineConversation } = await import("./bot-routine-conversation.tsx");
  const { createBotConversationStore } = await import("@sigo/bots/client");
  const scope = { botId: "iris", conversationId: "thread", createdAt: 90000 };
  const error = (id: string, payload: object) =>
    ({
      ...scope,
      id,
      kind: "error",
      status: "pending",
      version: 1,
      updatedAt: 90000,
      payload: { title: id, summary: "It stopped.", ...payload },
    }) as BotDecisionCardView;
  const withdrawn = error("withdrawn", { cause: "model", retryItemId: "asked", turnId: "turn" });
  const full = error("full", { cause: "context_full" });
  const rpc = createFakeRpcClient(() => ({
    items: [
      {
        ...scope,
        id: "answer",
        kind: "assistant_message",
        seq: 1,
        payloadJson: JSON.stringify({
          turnId: "turn",
          parts: [{ id: "text", kind: "withdrawn", text: "The old answer" }],
        }),
      },
    ],
  }));
  const [onAnswer, onStartFresh] = [vi.fn(), vi.fn()];
  const root = render(
    <QueryClientProvider client={createTestQueryClient()}>
      <BotRoutineConversation
        target={{ ...outsideTarget(bot), rpc }}
        conversation={createBotConversationStore(bot.id)}
        draftTarget={{ serviceOrigin: "https://s.example", environmentId: "env", botId: "iris" }}
        onChangeModel={vi.fn()}
        onStartFresh={onStartFresh}
        memory={{ documents: [], onOpen: vi.fn(), onUndo: undefined }}
        waitsFor={{ kind: "computer" }}
        bot={bot}
        computer="Studio"
        now={100000}
        cards={[withdrawn, full]}
        online
        onShow={vi.fn()}
        onAnswer={onAnswer}
        answering={false}
        name="Morning digest"
        hit={{
          ...hit,
          triggerKind: "schedule",
          state: { kind: "reported", report: "Yesterday" },
          manual: false,
          tainted: false,
          pushSuppressedReason: null,
          finishedAt: 91000,
        }}
      />
    </QueryClientProvider>,
  );
  await vi.waitFor(() => expect(textOf(root.container)).toContain("The old answer"));
  await press(root, "Try again");
  expect(onAnswer).toHaveBeenCalledWith(withdrawn, { decision: "retry" });
  // The answer says it, so no card does.
  expect(textOf(root.container)).not.toContain("Iris did not get an answer");
  await press(root, "Start fresh\u2026");
  expect(onStartFresh).toHaveBeenCalledWith(full);
  act(() => root.unmount());
});
