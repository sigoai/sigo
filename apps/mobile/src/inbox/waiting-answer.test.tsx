// What waits for the person outside of its chat: Home's card and Quick reply answer it through the same service.
import { createTestQueryClient } from "@sigo/state/testing";
import type { InboxEntry } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { asking, IDLE, QUESTIONS, STATUSES } from "../dev/gallery/chat-states.ts";
import { chatComputer, chatFull, type ChatComputer } from "../test/chat-computer.ts";
import { byTestID, press, refusal, shows, textOf } from "../test/chat-harness.ts";
import { InboxRows, type RowContext } from "./inbox-rows.tsx";
import { QuickReply } from "./quick-reply.tsx";

const fake = vi.hoisted(() => ({
  computer: undefined as ChatComputer | undefined,
  preview: vi.fn(async (): Promise<unknown> => ({ status: "current", tail: ["Advance?"] })),
  chooseView: vi.fn(),
}));

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Modal: "Modal",
  Platform: { OS: "ios", Version: 26 },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { absoluteFill: {}, create: <T,>(styles: T) => styles, hairlineWidth: 0.5 },
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => fake.computer?.environment,
}));
vi.mock("../environment-api.ts", () => ({ previewInboxRequest: fake.preview }));
vi.mock("../storage/preferences-storage.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  chooseTerminalView: fake.chooseView,
}));
vi.mock("@sigo/environment/headless", () => ({
  useAccountInbox: () => [
    { computer: { id: "env", name: "MacBook Pro", online: true }, connected: true },
  ],
}));
vi.mock("./stale-request.tsx", () => ({ StaleRequestPanel: "StaleRequestPanel" }));
vi.mock("../ui/index.ts", async () => ({
  Button: (await import("../ui/primitives/button/Button.tsx")).Button,
  Callout: "Callout",
  Icon: "Icon",
  InitialTile: "InitialTile",
  initialTileTone: () => 1,
  RequestCard: (await import("../ui/patterns/request-card/RequestCard.tsx")).RequestCard,
  SkeletonList: "SkeletonList",
  STATUS_LABEL: { attention: "Needs you" },
  StatusDot: "StatusDot",
  SummaryCard: (await import("../ui/patterns/summary-card/SummaryCard.tsx")).SummaryCard,
  SwipeActions: "SwipeActions",
  Tag: "Tag",
  UnreadTitle: "Text",
  unreadLabel: () => "",
  useChatAnswer: (await import("../ui/patterns/request-card/useChatAnswer.ts")).useChatAnswer,
  waitingRequest: (await import("../ui/patterns/chat-thread/ChatThread.tsx")).waitingRequest,
}));

const reference = { environmentId: "env", coreId: "core", terminalId: "t1" };
const request = { reference, createdAt: 1, turn: 3, blockedAt: 400 };
const entry: InboxEntry = {
  reference,
  createdAt: 1,
  group: "attention",
  state: "needs_you",
  title: "claude",
  agent: "claude-code",
  kind: "question",
  message: "Move on to done?",
  progress: null,
  since: 400,
  turn: 3,
  parent: null,
  cwd: null,
  request,
  mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
};
const service = new URL("https://sigo.test");

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function open(node: ReactElement): Promise<Root> {
  const renderer = createRoot({ textComponentTypes: ["Text", "Callout", "Tag"] });
  act(() => renderer.render(node));
  // The state arrives, and the card is there long enough to take a tap.
  await wait(1);
  await wait(700);
  return renderer;
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Home's card", () => {
  const card = (status: object, over: Partial<RowContext> = {}) => {
    fake.computer = chatComputer(chatFull(status, []));
    const context: RowContext = {
      service,
      computers: new Map([["env", { name: "MacBook Pro", offline: false }]]),
      now: 1000,
      disabled: false,
      sidebar: false,
      selected: undefined,
      live: true,
      onOpen: vi.fn(),
      onOpenTerminal: vi.fn(),
      onMark: vi.fn(),
      onQuickReply: vi.fn(),
      onMenu: vi.fn(),
      ...over,
    };
    return { context, node: <InboxRows rows={[{ entry, helpers: [] }]} context={context} /> };
  };

  it("carries the options from the terminal's chat, and answers there", async () => {
    const { context, node } = card(asking(QUESTIONS.options));
    const renderer = await open(node);
    // Only the status is followed: no messages come with it.
    expect(fake.computer?.watching()).toEqual([0]);
    expect(textOf(byTestID(renderer, "request-card"))).toContain("Wait for Android");
    // The question stands once, on the card.
    expect(textOf(renderer.container)).not.toContain("Move on to done?");
    await press(renderer, "Later");
    expect(context.onMark).toHaveBeenCalledWith(entry, "snooze");
    await press(renderer, "Wait for Android");
    expect(fake.computer?.calls("Answer")).toEqual([
      { terminal: reference, requestId: "r1", answers: [{ questionId: "q1", optionIds: ["2"] }] },
    ]);
    expect(shows(renderer, "request-card")).toBe(false);
    act(() => renderer.unmount());
  });

  it("offers Open where the agent shows its own screen", async () => {
    const { context, node } = card(STATUSES.panel);
    const renderer = await open(node);
    expect(textOf(renderer.container)).toContain("Move on to done?");
    expect(shows(renderer, "request-card")).toBe(false);
    await press(renderer, "Open");
    expect(context.onOpenTerminal).toHaveBeenCalledWith(entry);
    act(() => renderer.unmount());
  });

  it("follows no terminal while Home is not on the screen", async () => {
    const renderer = await open(card(asking(QUESTIONS.options), { live: false }).node);
    expect(fake.computer?.watching()).toEqual([]);
    expect(textOf(renderer.container)).toContain("Move on to done?");
    act(() => renderer.unmount());
  });
});

describe("Quick reply", () => {
  const reply = async (status: object) => {
    fake.computer = chatComputer(chatFull(status, []));
    const calls = {
      onClose: vi.fn(),
      onOpenTerminal: vi.fn(),
      onMark: vi.fn(),
      onShowInComputers: vi.fn(),
    };
    const renderer = await open(
      <QueryClientProvider client={createTestQueryClient()}>
        <QuickReply
          service={service}
          feed={{ connectionToken: () => "token" } as never}
          entry={entry}
          request={request}
          computerName="MacBook Pro"
          now={1000}
          {...calls}
        />
      </QueryClientProvider>,
    );
    return { renderer, ...calls };
  };

  it("offers the agent's answers below the end of the terminal, and closes once one went in", async () => {
    const { renderer, onClose } = await reply(asking(QUESTIONS.options));
    expect(textOf(byTestID(renderer, "quick-reply-tail"))).toBe("Advance?");
    expect(textOf(byTestID(renderer, "quick-reply-options"))).toBe(
      "Mark as unverifiedWait for Android",
    );
    const choose = () =>
      act(async () => {
        byTestID(renderer, "quick-reply-option-1").props.onPress();
        for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
      });
    if (fake.computer) fake.computer.replies.Answer = { refusal: refusal("Not sent.") };
    await choose();
    expect(textOf(byTestID(renderer, "quick-reply-problem"))).toBe("Not sent.");
    expect(onClose).not.toHaveBeenCalled();
    if (fake.computer) delete fake.computer.replies.Answer;
    await wait(700);
    await choose();
    expect(onClose).toHaveBeenCalledOnce();
    act(() => renderer.unmount());
  });

  it("opens the chat for what cannot be answered with one tap", async () => {
    for (const status of [STATUSES.panel, asking(QUESTIONS.several), asking(QUESTIONS.many)]) {
      const { renderer, onOpenTerminal } = await reply(status);
      expect(shows(renderer, "quick-reply-options")).toBe(false);
      act(() => byTestID(renderer, "quick-reply-open-chat").props.onPress());
      expect(fake.chooseView).toHaveBeenLastCalledWith(reference, "chat");
      expect(onOpenTerminal).toHaveBeenCalledOnce();
      act(() => renderer.unmount());
    }
  });

  it("shows a request that was handled meanwhile as such", async () => {
    fake.preview.mockResolvedValueOnce({ status: "handled" });
    const { renderer } = await reply(IDLE);
    expect(renderer.container.queryAll(({ type }) => type === "StaleRequestPanel")).toHaveLength(1);
    act(() => renderer.unmount());
  });
});
