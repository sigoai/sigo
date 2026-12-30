import { createTestQueryClient } from "@sigo/state/testing";
import type { InboxEntry } from "@sigo/terminals/contract";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ComponentProps } from "react";
import type { Root } from "test-renderer";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { asking, IDLE, QUESTIONS, STATUSES } from "../dev/gallery/chat-states.ts";
import { chatComputer, chatFull, type ChatComputer } from "../test/chat-computer.ts";
import { byTestID, refusal, render, shows, textOf } from "../test/chat-harness.ts";
import { UNDO_MS } from "./quick-reply-undo.tsx";
import { QuickReply } from "./quick-reply.tsx";

const fake = vi.hoisted(() => ({
  computer: undefined as ChatComputer | undefined,
  online: true,
  preview: vi.fn(async (): Promise<unknown> => ({ status: "current", tail: ["Advance?"] })),
  chooseView: vi.fn(),
}));

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
  Modal: "Modal",
  FlatList: "FlatList",
  Image: "Image",
  Platform: { OS: "ios", Version: 26 },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { absoluteFill: {}, create: <T,>(styles: T) => styles, hairlineWidth: 0.5 },
  Text: "Text",
  View: "View",
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-svg", async () => (await import("../test/bot-chat.tsx")).svgMock());
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}));
vi.mock("../environment/relay.ts", () => ({
  relayConnectionFor: () => fake.computer?.environment,
}));
vi.mock("../environment-api.ts", () => ({
  previewInboxRequest: fake.preview,
  subscribeTerminalPreviews: async () => undefined,
}));
vi.mock("../storage/preferences-storage.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  chooseTerminalView: fake.chooseView,
}));
vi.mock("@sigo/environment/headless", () => ({
  useAccountInbox: () => [
    { computer: { id: "env", name: "MacBook Pro", online: fake.online }, connected: fake.online },
  ],
}));
vi.mock("../lending/lending-context.ts", () => ({ useLoanAction: () => undefined }));
vi.mock("./stale-request.tsx", () => ({ StaleRequestPanel: "StaleRequestPanel" }));
vi.mock("../ui/index.ts", async () => ({
  AgentMark: "AgentMark",
  Button: "Text",
  Callout: "Text",
  Icon: "Icon",
  SkeletonList: "SkeletonList",
  StateMark: "StateMark",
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
  title: "SIGO-13 wrap-up",
  agent: "claude-code",
  kind: "question",
  message: "Move on to done?",
  progress: null,
  since: 400,
  turn: 3,
  parent: null,
  cwd: "/work/sigo",
  request,
  mark: { read: false, snoozedUntil: null, remindedAt: null, muted: false },
};

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

async function open(status: object, props: Partial<ComponentProps<typeof QuickReply>> = {}) {
  fake.computer = chatComputer(chatFull(status, []));
  const calls = {
    onClose: vi.fn(),
    onOpenTerminal: vi.fn(),
    onMark: vi.fn(),
    onShowInComputers: vi.fn(),
  };
  const renderer = render(
    <QueryClientProvider client={createTestQueryClient()}>
      <QuickReply
        service={new URL("https://sigo.test")}
        feed={{ connectionToken: () => "token" } as never}
        entry={entry}
        request={request}
        computerName="MacBook Pro"
        now={12 * 60_000}
        {...calls}
        {...props}
      />
    </QueryClientProvider>,
  );
  await wait(700);
  return { renderer, ...calls };
}

const press = (renderer: Root, testID: string) =>
  act(async () => {
    byTestID(renderer, testID).props.onPress();
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  });
const menu = (renderer: Root) =>
  renderer.container
    .queryAll(({ props }) => props.accessibilityRole === "menuitem")
    .map((item) => textOf(item));

beforeEach(() => {
  vi.useFakeTimers();
  fake.online = true;
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

test("has the end of the terminal, the answers in whole words, and what does no harm", async () => {
  const { renderer, onMark, onShowInComputers } = await open(asking(QUESTIONS.options));
  expect(textOf(byTestID(renderer, "quick-reply-tail"))).toBe("Advance?");
  expect(menu(renderer)).toEqual([
    "Mark as unverified",
    "Wait for Android",
    "Pin",
    "Remind in 1 hour",
    "Mute",
    "Show its Space",
  ]);
  await press(renderer, "quick-reply-menu-snooze");
  expect(onMark).toHaveBeenCalledWith("snooze");
  await press(renderer, "quick-reply-menu-space");
  expect(onShowInComputers).toHaveBeenCalledOnce();
  act(() => renderer.unmount());
});

test("holds an answer for five seconds, and Undo takes it back (rule A12)", async () => {
  const { renderer, onClose } = await open(asking(QUESTIONS.options));
  await press(renderer, "quick-reply-option-1");
  expect(shows(renderer, "quick-reply")).toBe(false);
  expect(textOf(byTestID(renderer, "quick-reply-held"))).toContain(
    "Answered \u201cMark as unverified\u201dSIGO-13 wrap-up",
  );
  await wait(UNDO_MS - 1);
  expect(fake.computer?.calls("Answer")).toEqual([]);
  await press(renderer, "quick-reply-undo");
  expect(shows(renderer, "quick-reply")).toBe(true);
  await wait(UNDO_MS);
  expect(fake.computer?.calls("Answer")).toEqual([]);

  await press(renderer, "quick-reply-option-2");
  await wait(UNDO_MS);
  expect(fake.computer?.calls("Answer")).toEqual([
    { terminal: reference, requestId: "r1", answers: [{ questionId: "q1", optionIds: ["2"] }] },
  ]);
  expect(onClose).toHaveBeenCalledOnce();
  act(() => renderer.unmount());
});

test("a held answer leaves with its page, once, and closes nothing that came after it", async () => {
  const { renderer, onClose } = await open(asking(QUESTIONS.options));
  await press(renderer, "quick-reply-option-1");
  act(() => renderer.unmount());
  await wait(UNDO_MS);
  expect(fake.computer?.calls("Answer")).toHaveLength(1);
  expect(onClose).not.toHaveBeenCalled();
});

test("comes back with the reason when an answer did not go in", async () => {
  const { renderer, onClose } = await open(asking(QUESTIONS.options));
  if (fake.computer) fake.computer.replies.Answer = { refusal: refusal("Not sent.") };
  await press(renderer, "quick-reply-option-1");
  await wait(UNDO_MS);
  expect(textOf(byTestID(renderer, "quick-reply-problem"))).toBe("Not sent.");
  expect(onClose).not.toHaveBeenCalled();
  act(() => renderer.unmount());
});

test("opens the chat for what cannot be answered with one tap", async () => {
  for (const status of [STATUSES.panel, asking(QUESTIONS.several), asking(QUESTIONS.many)]) {
    const { renderer, onOpenTerminal } = await open(status);
    expect(shows(renderer, "quick-reply-options")).toBe(false);
    expect(menu(renderer)[0]).toBe("Open chat");
    await press(renderer, "quick-reply-open-chat");
    expect(fake.chooseView).toHaveBeenLastCalledWith(reference, "chat");
    expect(onOpenTerminal).toHaveBeenCalledOnce();
    act(() => renderer.unmount());
  }
});

test("stops an agent that works, which has nothing to answer", async () => {
  const working = { ...entry, group: "active", state: "in_progress", request: null } as InboxEntry;
  const { renderer, onClose } = await open(STATUSES.working, {
    entry: { ...working, mark: { ...entry.mark, pinned: true } },
    request: undefined,
  });
  expect(menu(renderer)).toEqual(["Unpin", "Mute", "Show its Space", "Stop"]);
  await press(renderer, "quick-reply-stop");
  expect(fake.computer?.calls("Stop")).toEqual([{ terminal: reference }]);
  expect(onClose).toHaveBeenCalledOnce();
  act(() => renderer.unmount());
});

test("offers nothing that needs a computer which is not there", async () => {
  fake.online = false;
  const { renderer } = await open(asking(QUESTIONS.options));
  expect(shows(renderer, "quick-reply-options")).toBe(false);
  const enabled = renderer.container
    .queryAll(({ props }) => props.accessibilityRole === "menuitem" && !props.disabled)
    .map((item) => textOf(item));
  expect(enabled).toEqual(["Show its Space"]);
  act(() => renderer.unmount());
});

test("shows a request that was handled meanwhile as such", async () => {
  fake.preview.mockResolvedValueOnce({ status: "handled" });
  const { renderer } = await open(IDLE);
  expect(renderer.container.queryAll(({ type }) => type === "StaleRequestPanel")).toHaveLength(1);
  act(() => renderer.unmount());
});
