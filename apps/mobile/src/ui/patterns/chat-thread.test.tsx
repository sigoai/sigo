import { act, type ReactElement } from "react";
import { KeyboardController, useKeyboardState } from "react-native-keyboard-controller";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { ChatThread } from "./chat-thread/ChatThread.tsx";
import type { ChatEntry } from "./chat-thread/chatThreadTypes.ts";
import { RequestCard } from "./request-card/RequestCard.tsx";

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Image: "Image",
  Platform: { OS: "android", Version: 36 },
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { absoluteFill: {} },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
// The status palette mapping only; its animated badge is not under test here.
vi.mock("../primitives/status-badge/StatusBadge.tsx", () => ({
  statusColor: (status: string) => `status-${status}`,
}));
vi.mock("react-native-reanimated", async () =>
  (await import("../../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 20, left: 0 }),
}));
vi.mock("../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({
    surfaceCanvas: "#07070c",
    fillPrimary: "#PRIMARY",
    fgOnPrimary: "#ONPRIMARY",
    fg: "#FG",
    fgMuted: "#MUTED",
    fgSubtle: "#TEXT3",
    danger: "#DANGER",
    fgDisabled: "#DISABLED",
  }),
}));

const minute = 60_000;

const ENTRIES: readonly ChatEntry[] = [
  { kind: "separator", id: "s", label: "New conversation", time: "10:12" },
  { kind: "user", id: "u", text: "Wrap up SIGO-13" },
  { kind: "markdown", id: "m", text: "## Done\n\nMerged `5a993123`." },
  {
    kind: "tools",
    id: "t",
    tools: [
      {
        id: "check",
        kind: "command",
        label: "pnpm check",
        summary: "412 passed",
        status: "done",
        block: { label: "Command output", lines: [{ parts: [{ text: "lint passed" }] }] },
      },
      {
        id: "edit",
        kind: "edit",
        label: "Edit",
        summary: "a.ts",
        counts: { added: 4, removed: 2 },
        status: "done",
        block: { label: "File changes", lines: [], open: { file: "src/a.ts", diff: true } },
      },
      { id: "run", kind: "command", label: "pnpm test", summary: "12 s", status: "running" },
    ],
  },
  {
    kind: "subagent",
    id: "sa",
    agent: {
      type: "Explore",
      task: "Find record kinds",
      meta: "4 tools · 31 s",
      status: "done",
      tools: [
        { id: "1", label: "Read", summary: "a", status: "done" },
        { id: "2", label: "Read", summary: "b", status: "done" },
        { id: "3", label: "Read", summary: "c", status: "done" },
        { id: "4", label: "Read", summary: "d", status: "done" },
      ],
      result: "Found 7 kinds.",
    },
  },
];

function render(node: ReactElement): Root {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function all(renderer: Root, match: (props: Record<string, unknown>) => boolean): TestInstance[] {
  return renderer.container.queryAll((element) => match(element.props));
}

function byTestID(renderer: Root, testID: string): TestInstance {
  const matches = all(renderer, (props) => props.testID === testID);
  expect(matches).toHaveLength(1);
  return matches[0] as TestInstance;
}

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

describe("RequestCard（iOS）", () => {
  it("按键模式：等待时长按起点算，五个 44 命中区键带动作读屏名，「还有 N 个」回 Inbox", () => {
    const onKey = vi.fn();
    const onTerminal = vi.fn();
    const onInbox = vi.fn();
    const renderer = render(
      <RequestCard
        quickKeys
        waitedSince={0}
        now={4 * minute + 5_000}
        question="推进 done 吗？"
        others={1}
        onKey={onKey}
        onTerminal={onTerminal}
        onInbox={onInbox}
      />,
    );
    const card = byTestID(renderer, "request-card");
    expect(card.props.accessibilityLabel).toBe("Waiting for reply");
    expect(textOf(card)).toContain("Waiting for reply · 4 min");
    expect(textOf(byTestID(renderer, "request-card-inbox"))).toBe("1 more");

    const keys = all(renderer, (props) => String(props.testID).startsWith("request-card-key-"));
    expect(keys.map((key) => key.props.accessibilityLabel)).toEqual([
      "Send key 1",
      "Send key 2",
      "Send key 3",
      "Send Enter",
      "Send Esc",
    ]);
    for (const key of keys) expect(String(key.props.className)).toContain("h-[44px]");
    act(() => byTestID(renderer, "request-card-key-escape").props.onPress());
    expect(onKey).toHaveBeenCalledWith("escape");
    act(() => byTestID(renderer, "request-card-terminal").props.onPress());
    expect(onTerminal).toHaveBeenCalledOnce();
    act(() => byTestID(renderer, "request-card-inbox").props.onPress());
    expect(onInbox).toHaveBeenCalledOnce();
  });

  it("选项模式：整行选项，读屏名是键位加原文；没有其他等待时不画「还有 N 个」", () => {
    const onKey = vi.fn();
    const renderer = render(
      <RequestCard
        waitedSince={0}
        now={20_000}
        question="下一步？"
        others={0}
        options={[{ key: "2", text: "先等我测完" }]}
        onKey={onKey}
        onTerminal={vi.fn()}
        onInbox={vi.fn()}
      />,
    );
    expect(textOf(byTestID(renderer, "request-card"))).toContain("Waiting for reply · just now");
    expect(all(renderer, (props) => props.testID === "request-card-inbox")).toHaveLength(0);
    expect(all(renderer, (props) => props.testID === "request-card-terminal")).toHaveLength(1);
    const option = byTestID(renderer, "request-card-option-2");
    expect(option.props.accessibilityLabel).toBe("2 先等我测完");
    act(() => option.props.onPress());
    expect(onKey).toHaveBeenCalledWith("2");
  });
});

describe("RequestCard question tool (decision 0119)", () => {
  it("puts the header before the wait, a description under each label, and Other reply opens the terminal", () => {
    const onKey = vi.fn();
    const onTerminal = vi.fn();
    const renderer = render(
      <RequestCard
        waitedSince={0}
        now={20_000}
        header="Acceptance"
        question="Advance to done?"
        others={0}
        options={[
          { key: "1", text: "Mark as unverified", description: "Android checks stay open." },
          { key: "2", text: "Other reply…", opensTerminal: true },
        ]}
        onKey={onKey}
        onTerminal={onTerminal}
        onInbox={vi.fn()}
      />,
    );
    const card = textOf(byTestID(renderer, "request-card"));
    expect(card).toContain("Acceptance · Waiting for reply · just now");
    expect(card).toContain("Android checks stay open.");
    act(() => byTestID(renderer, "request-card-option-1").props.onPress());
    expect(onKey).toHaveBeenCalledWith("1");
    act(() => byTestID(renderer, "request-card-option-2").props.onPress());
    expect(onTerminal).toHaveBeenCalledOnce();
    expect(onKey).toHaveBeenCalledOnce();
  });

  it("with several questions offers only the terminal", () => {
    const onTerminal = vi.fn();
    const renderer = render(
      <RequestCard
        waitedSince={0}
        now={0}
        question="Which areas?"
        inTerminal
        others={0}
        onKey={vi.fn()}
        onTerminal={onTerminal}
        onInbox={vi.fn()}
      />,
    );
    expect(textOf(byTestID(renderer, "request-card"))).toContain(
      "The options are in the terminal; check them there, then come back",
    );
    expect(all(renderer, (props) => props.testID === "request-card-key-1")).toHaveLength(0);
    act(() => byTestID(renderer, "request-card-terminal").props.onPress());
    expect(onTerminal).toHaveBeenCalledOnce();
  });
});

describe("RequestCard several questions (decision 0141)", () => {
  const questions = [
    {
      header: "Place",
      question: "Where?",
      options: [
        { key: "1", text: "Materials" },
        { key: "2", text: "Settings" },
        { key: "3", text: "Other reply…", opensTerminal: true },
      ],
    },
    {
      question: "Which parts?",
      options: [
        { key: "1", text: "Rules" },
        { key: "2", text: "Memory" },
      ],
      multiple: true,
    },
  ];

  it("asks each question in turn and answers them all at once after the last", () => {
    const onAnswer = vi.fn();
    const renderer = render(
      <RequestCard
        waitedSince={0}
        now={0}
        question="Where?"
        questions={questions}
        others={0}
        onKey={vi.fn()}
        onAnswer={onAnswer}
        onTerminal={vi.fn()}
        onInbox={vi.fn()}
      />,
    );
    expect(textOf(byTestID(renderer, "request-card"))).toContain(
      "Place · 1 of 2 · Waiting for reply",
    );
    act(() => byTestID(renderer, "request-card-option-2").props.onPress());
    expect(onAnswer).not.toHaveBeenCalled();
    expect(textOf(byTestID(renderer, "request-card"))).toContain("2 of 2");
    expect(byTestID(renderer, "request-card-next").props.disabled).toBe(true);
    act(() => byTestID(renderer, "request-card-option-2").props.onPress());
    expect(byTestID(renderer, "request-card-option-2").props.accessibilityState).toEqual({
      checked: true,
    });
    act(() => byTestID(renderer, "request-card-next").props.onPress());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith([["2"], ["2"]]);
  });

  it("goes back with the pick kept, and shows the terminal's last lines in keys mode", () => {
    const onAnswer = vi.fn();
    const renderer = render(
      <RequestCard
        waitedSince={0}
        now={0}
        question="Where?"
        questions={questions}
        others={0}
        onKey={vi.fn()}
        onAnswer={onAnswer}
        onTerminal={vi.fn()}
        onInbox={vi.fn()}
      />,
    );
    act(() => byTestID(renderer, "request-card-option-1").props.onPress());
    act(() => byTestID(renderer, "request-card-back").props.onPress());
    expect(textOf(byTestID(renderer, "request-card"))).toContain("1 of 2");
    const keys = render(
      <RequestCard
        waitedSince={0}
        now={0}
        question="Action Required"
        quickKeys
        tail={["", "Run mkdir?", "  1. Yes", ""]}
        others={0}
        onKey={vi.fn()}
        onTerminal={vi.fn()}
        onInbox={vi.fn()}
      />,
    );
    expect(textOf(byTestID(keys, "request-card-tail"))).toBe("Run mkdir?\n  1. Yes");
  });
});

describe("ChatThread (IOSChat)", () => {
  function renderThread(props: Partial<Parameters<typeof ChatThread>[0]> = {}) {
    const handlers = {
      onSend: vi.fn(async () => true),
      onKey: vi.fn(),
      onTerminal: vi.fn(),
      onInbox: vi.fn(),
      onRetry: vi.fn(),
      onLoadOlder: vi.fn(),
    };
    const renderer = render(<ChatThread entries={ENTRIES} {...handlers} {...props} />);
    return { renderer, ...handlers };
  }

  it("draws the shared conversation: separator, bubble, Markdown, tool rows with status on the icon", () => {
    const { renderer } = renderThread();
    const messages = byTestID(renderer, "chat-thread-messages");
    expect(textOf(messages)).toContain("New conversation · 10:12");
    expect(textOf(messages)).toContain("Wrap up SIGO-13");
    expect(textOf(messages)).toContain("Done");
    expect(textOf(messages)).toContain("Merged 5a993123.");
    expect(byTestID(renderer, "chat-thread-tool-edit").props.accessibilityLabel).toBe(
      "Edit, a.ts, 4 lines added, 2 removed, done",
    );
    // Only the running row swaps its icon for a spinner (decision 0098).
    expect(renderer.container.queryAll((node) => node.type === "ActivityIndicator")).toHaveLength(
      1,
    );

    const tool = byTestID(renderer, "chat-thread-tool-check");
    expect(tool.props.accessibilityState).toEqual({ expanded: false });
    expect(textOf(messages)).not.toContain("lint passed");
    act(() => tool.props.onPress());
    expect(textOf(byTestID(renderer, "chat-thread-messages"))).toContain("lint passed");
  });

  it("opens an edit directly in Changes", () => {
    const onOpenDiff = vi.fn();
    const { renderer } = renderThread({ onOpenDiff });
    const edit = byTestID(renderer, "chat-thread-tool-edit");
    expect(edit.props.accessibilityRole).toBe("link");
    act(() => edit.props.onPress());
    expect(onOpenDiff).toHaveBeenCalledWith("src/a.ts");
  });

  it("dismisses the keyboard on message taps while leaving controls and the draft usable", () => {
    const dismiss = vi.mocked(KeyboardController.dismiss).mockClear();
    const visibility = vi.spyOn(KeyboardController, "isVisible").mockReturnValue(true);
    try {
      const onOpenDiff = vi.fn();
      const { renderer } = renderThread({ draft: "Keep writing", onOpenDiff });
      const [messageArea] = all(renderer, (props) => typeof props.onTouchStart === "function");
      const edit = byTestID(renderer, "chat-thread-tool-edit");
      const touch = (timestamp: number, pageX = 30, touches = [{}]) => ({
        nativeEvent: { pageX, pageY: 40, timestamp, touches },
      });

      act(() => {
        messageArea?.props.onTouchStart(touch(0));
        messageArea?.props.onTouchEnd(touch(50, 30, []));
      });
      expect(dismiss).toHaveBeenCalledOnce();

      act(() => {
        messageArea?.props.onTouchStart(touch(100));
        edit.props.onPress();
        messageArea?.props.onTouchEnd(touch(150, 30, []));
      });
      expect(dismiss).toHaveBeenCalledTimes(2);
      expect(onOpenDiff).toHaveBeenCalledExactlyOnceWith("src/a.ts");
      expect(byTestID(renderer, "chat-thread-composer-input").props.value).toBe("Keep writing");

      act(() => {
        messageArea?.props.onTouchStart(touch(200));
        messageArea?.props.onTouchMove(touch(230, 60));
        messageArea?.props.onTouchEnd(touch(250, 30, []));
        messageArea?.props.onTouchStart(touch(300));
        messageArea?.props.onTouchEnd(touch(850, 30, []));
        messageArea?.props.onTouchStart(touch(900));
        messageArea?.props.onTouchCancel();
        messageArea?.props.onTouchEnd(touch(950, 30, []));
      });
      expect(dismiss).toHaveBeenCalledTimes(2);
    } finally {
      visibility.mockRestore();
      dismiss.mockClear();
    }
  });

  it("keeps an unanswered request visible while typing and dismisses the keyboard when tapped", () => {
    vi.mocked(useKeyboardState).mockReturnValue(true);
    try {
      const { renderer } = renderThread({
        request: { waitedSince: 0, now: minute, question: "Advance to done?", others: 0 },
      });
      expect(all(renderer, (props) => props.testID === "request-card")).toHaveLength(0);
      const folded = byTestID(renderer, "chat-thread-folded-request");
      expect(folded.props.accessibilityLabel).toContain("Advance to done?");
      act(() => folded.props.onPress());
      expect(KeyboardController.dismiss).toHaveBeenCalledOnce();
    } finally {
      vi.mocked(useKeyboardState).mockReturnValue(false);
      vi.mocked(KeyboardController.dismiss).mockClear();
    }
  });

  it("allows an image-only draft and blocks Send while its upload is pending", async () => {
    const items = [{ id: "a", uri: "file:///draft.jpg", status: "ready" as const }];
    const { renderer, onSend } = renderThread({
      images: { items, pending: false, failed: false, onRemove: vi.fn() },
    });
    await act(async () => byTestID(renderer, "chat-thread-composer-send").props.onPress());
    expect(onSend).toHaveBeenCalledWith("");
    const pending = renderThread({
      images: { items, pending: true, failed: false, onRemove: vi.fn() },
    });
    const send = byTestID(pending.renderer, "chat-thread-composer-send");
    expect(send.props.disabled).toBe(true);
    expect(send.props.accessibilityLabel).toBe("Uploading image");
  });

  it("opens a subagent to three nested tools, then the rest and its report", () => {
    const { renderer } = renderThread();
    const head = byTestID(renderer, "chat-thread-subagent-Explore");
    expect(textOf(byTestID(renderer, "chat-thread-messages"))).toContain("4 tools · 31 s");
    act(() => head.props.onPress());
    const messages = () => textOf(byTestID(renderer, "chat-thread-messages"));
    expect(messages()).toContain("Readc");
    expect(messages()).not.toContain("Readd");
    expect(messages()).toContain("Found 7 kinds.");
    const more = all(renderer, (props) => props.accessibilityRole === "button").find(
      (node) => textOf(node) === "1 more tools",
    );
    act(() => more?.props.onPress());
    expect(messages()).toContain("Readd");
  });

  it("shows why there is no conversation, with the way forward (decision 0091)", () => {
    const unavailable = renderThread({
      entries: [],
      status: "unavailable",
      statusDetail: "This version of the agent is not supported by this version of Sigo.",
    });
    const notice = byTestID(unavailable.renderer, "chat-thread-status");
    expect(textOf(notice)).toContain("Chat isn't available for this terminal");
    expect(textOf(notice)).toContain("not supported by this version of Sigo");
    expect(all(unavailable.renderer, (props) => props.testID === "chat-thread-retry")).toHaveLength(
      0,
    );
    expect(
      all(unavailable.renderer, (props) => props.testID === "chat-thread-composer-input"),
    ).toHaveLength(0);
    act(() => byTestID(unavailable.renderer, "chat-thread-terminal").props.onPress());
    expect(unavailable.onTerminal).toHaveBeenCalledOnce();

    const failed = renderThread({ entries: [], status: "error" });
    act(() => byTestID(failed.renderer, "chat-thread-retry").props.onPress());
    expect(failed.onRetry).toHaveBeenCalledOnce();

    const empty = renderThread({ entries: [], status: "notStarted" });
    expect(textOf(byTestID(empty.renderer, "chat-thread-status"))).toContain("No conversation yet");
    expect(all(empty.renderer, (props) => props.testID === "chat-thread-terminal")).toHaveLength(0);
    byTestID(empty.renderer, "chat-thread-composer-input");

    const loading = renderThread({ entries: [], status: "loading" });
    expect(byTestID(loading.renderer, "chat-thread-loading").props.accessibilityLabel).toBe(
      "Loading conversation",
    );
  });

  it("asks for earlier messages near the top and shows the pill while they load", () => {
    const { renderer, onLoadOlder } = renderThread();
    const scroll = (y: number) =>
      act(() => {
        byTestID(renderer, "chat-thread-messages").props.onScroll({
          nativeEvent: {
            contentOffset: { y },
            contentSize: { height: 2000 },
            layoutMeasurement: { height: 600 },
          },
        });
      });
    scroll(900);
    expect(onLoadOlder).not.toHaveBeenCalled();
    scroll(10);
    expect(onLoadOlder).toHaveBeenCalledOnce();

    const loading = renderThread({ loadingOlder: true });
    expect(
      all(loading.renderer, (props) => props.accessibilityLabel === "Loading earlier messages"),
    ).toHaveLength(1);
  });

  it("keeps the reader's place only while they read earlier messages, so new ones show at the bottom", () => {
    const { renderer } = renderThread();
    const messages = () => byTestID(renderer, "chat-thread-messages");
    const scroll = (y: number) =>
      act(() => {
        messages().props.onScroll({
          nativeEvent: {
            contentOffset: { y },
            contentSize: { height: 2000 },
            layoutMeasurement: { height: 600 },
          },
        });
      });
    // Holding the first message still would push a new one under the composer while the thread is short.
    expect(messages().props.maintainVisibleContentPosition).toBeUndefined();
    scroll(900);
    expect(messages().props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
    scroll(1400);
    expect(messages().props.maintainVisibleContentPosition).toBeUndefined();
  });

  it("offers Jump to latest once the reader leaves the end, and it takes them back there", async () => {
    const { renderer } = renderThread();
    const messages = () => byTestID(renderer, "chat-thread-messages");
    const jump = () => all(renderer, (props) => props.testID === "chat-thread-jump");
    // The list stays hidden until it has landed at the end below the composer.
    expect(messages().props.style).toEqual({ opacity: 0 });
    act(() => {
      messages().props.onContentSizeChange(390, 2000);
      messages().props.onContentInsetChange({ top: 0, bottom: 120 });
    });
    // It lands on the next frame, once the new inset has reached the native scroll view.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(messages().props.style).toEqual({ opacity: 1 });
    // A tap can reach an entry while the message area dismisses the keyboard.
    expect(messages().props.keyboardShouldPersistTaps).toBe("always");
    expect(messages().props.keyboardDismissMode).toBe("none");
    expect(jump()).toHaveLength(0);
    act(() => {
      messages().props.onScroll({
        nativeEvent: {
          contentOffset: { y: 900 },
          contentSize: { height: 2000 },
          layoutMeasurement: { height: 600 },
        },
      });
    });
    const button = jump()[0];
    expect(button?.props.accessibilityLabel).toBe("Jump to latest");
    act(() => (button?.props.onPress as () => void)());
    expect(jump()).toHaveLength(0);
  });

  it("puts the request card above the composer; sending trims, clears, and returns text that did not go out", async () => {
    const onSend = vi.fn(async () => false);
    const { renderer, onKey } = renderThread({
      onSend,
      request: {
        waitedSince: 0,
        now: minute,
        question: "Advance to done?",
        others: 0,
        options: [{ key: "1", text: "Advance" }],
      },
    });
    act(() => byTestID(renderer, "request-card-option-1").props.onPress());
    expect(onKey).toHaveBeenCalledWith("1");

    const input = byTestID(renderer, "chat-thread-composer-input");
    expect(input.props.placeholder).toBe("Message claude");
    act(() => input.props.onChangeText("  run check  "));
    await act(async () => byTestID(renderer, "chat-thread-composer-send").props.onPress());
    expect(onSend).toHaveBeenCalledExactlyOnceWith("run check");
    expect(byTestID(renderer, "chat-thread-composer-input").props.value).toBe("run check");
  });

  it("lists files for @ above the composer and puts the picked one in the draft (SIGO-501)", async () => {
    vi.useFakeTimers();
    const searchFiles = vi.fn(async () => [
      { mention: "src/app.ts", name: "app.ts", dir: "src" },
      { mention: "docs/", folder: true as const, name: "docs/", dir: "" },
    ]);
    const { renderer } = renderThread({ searchFiles });
    const input = () => byTestID(renderer, "chat-thread-composer-input");
    act(() => input().props.onChangeText("look at @ap"));
    act(() =>
      input().props.onSelectionChange({ nativeEvent: { selection: { start: 11, end: 11 } } }),
    );
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(searchFiles).toHaveBeenCalledWith("ap", expect.any(AbortSignal));
    expect(textOf(byTestID(renderer, "chat-file-picker"))).toContain("app.ts");
    const row = all(renderer, (props) => props.accessibilityLabel === "app.ts, src");
    act(() => row[0]?.props.onPress());
    expect(input().props.value).toBe("look at @src/app.ts ");
    expect(input().props.selection).toEqual({ start: 20, end: 20 });
    expect(all(renderer, (props) => props.testID === "chat-file-picker")).toHaveLength(0);
    vi.useRealTimers();
  });

  it("lists the agent's commands for / at the start, and a tap puts one in the draft (SIGO-512)", async () => {
    const onTerminal = vi.fn();
    const listCommands = vi.fn(async () => [
      { name: "compact", description: "Compact the conversation" },
      { name: "review", description: "Review the changes", hint: "what to review" },
      { name: "model", description: "Pick a model", terminal: true as const },
    ]);
    const { renderer, onSend } = renderThread({ listCommands, onTerminal });
    const input = () => byTestID(renderer, "chat-thread-composer-input");
    const typeAtEnd = (text: string) => {
      act(() => input().props.onChangeText(text));
      act(() =>
        input().props.onSelectionChange({
          nativeEvent: { selection: { start: text.length, end: text.length } },
        }),
      );
    };
    typeAtEnd("/re");
    await act(async () => undefined);
    expect(listCommands).toHaveBeenCalledOnce();
    expect(textOf(byTestID(renderer, "chat-command-picker"))).toBe(
      "/review what to reviewReview the changes",
    );
    act(() => all(renderer, (props) => props.accessibilityLabel === "/review")[0]?.props.onPress());
    expect(input().props.value).toBe("/review ");
    expect(input().props.selection).toEqual({ start: 8, end: 8 });
    expect(all(renderer, (props) => props.testID === "chat-command-picker")).toHaveLength(0);

    // One that opens a dialog runs at once and brings up the terminal, where the dialog shows.
    typeAtEnd("/mo");
    await act(async () => undefined);
    await act(async () =>
      all(
        renderer,
        (props) => props.accessibilityLabel === "/model, opens in Terminal",
      )[0]?.props.onPress(),
    );
    expect(onSend).toHaveBeenCalledExactlyOnceWith("/model");
    expect(onTerminal).toHaveBeenCalledOnce();
    // A slash later in a message is plain text.
    typeAtEnd("see a/b");
    expect(all(renderer, (props) => props.testID === "chat-command-picker")).toHaveLength(0);
  });

  it("keeps Send waiting while a pasted image uploads, then puts its path before the draft", async () => {
    let track: ((upload: Promise<string | undefined>) => void) | undefined;
    const { renderer } = renderThread({
      attach: (next) => {
        track = next;
        return null;
      },
    });
    let finish: (text: string | undefined) => void = () => undefined;
    act(() => track?.(new Promise((resolve) => (finish = resolve))));
    act(() => byTestID(renderer, "chat-thread-composer-input").props.onChangeText("what is this"));
    expect(byTestID(renderer, "chat-thread-composer-send").props.accessibilityLabel).toBe(
      "Uploading image",
    );
    expect(textOf(renderer.container)).toContain("Uploading 1 image");
    await act(async () => finish("'/tmp/sigo-chat.png'"));
    expect(byTestID(renderer, "chat-thread-composer-input").props.value).toBe(
      "'/tmp/sigo-chat.png' what is this",
    );
    expect(byTestID(renderer, "chat-thread-composer-send").props.accessibilityLabel).toBe("Send");
  });

  it("greys out attach for an agent that takes no images, and says why when tapped (decision 0107)", () => {
    const onAttachRefused = vi.fn();
    const { renderer } = renderThread({ onAttachRefused });
    const button = byTestID(renderer, "chat-thread-composer-upload-refused");
    expect(button.props.accessibilityState).toEqual({ disabled: true });
    act(() => button.props.onPress());
    expect(onAttachRefused).toHaveBeenCalledOnce();
  });

  it("while the agent works, an empty draft shows Stop instead of Send; typing brings Send back (decision 0108)", async () => {
    let finish: () => void = () => undefined;
    const onStop = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { renderer } = renderThread({ onStop });
    const stop = () => all(renderer, (props) => props.testID === "chat-thread-composer-stop");
    expect(stop()).toHaveLength(1);
    expect(all(renderer, (props) => props.testID === "chat-thread-composer-send")).toHaveLength(0);
    act(() => byTestID(renderer, "chat-thread-composer-input").props.onChangeText("also the docs"));
    expect(stop()).toHaveLength(0);
    act(() => byTestID(renderer, "chat-thread-composer-input").props.onChangeText(""));
    act(() => stop()[0]?.props.onPress());
    act(() => stop()[0]?.props.onPress());
    // One Stop at a time: a second tap waits for core's answer.
    expect(onStop).toHaveBeenCalledOnce();
    expect(stop()[0]?.props.accessibilityLabel).toBe("Stopping");
    await act(async () => finish());
    expect(stop()[0]?.props.accessibilityLabel).toBe("Stop");
  });

  it("supports controlled draft and onDraftChange so drafts survive remount and clear on send", async () => {
    let value = "unsent message";
    const onDraftChange = vi.fn((next: string | ((current: string) => string)) => {
      value = typeof next === "function" ? next(value) : next;
    });
    const onSend = vi.fn(async () => false);
    const { renderer } = renderThread({ draft: value, onDraftChange, onSend });

    expect(byTestID(renderer, "chat-thread-composer-input").props.value).toBe("unsent message");
    act(() => byTestID(renderer, "chat-thread-composer-input").props.onChangeText("updated draft"));
    expect(value).toBe("updated draft");

    // Failed send clears optimistically then restores the controlled draft.
    act(() =>
      renderer.render(
        <ChatThread
          entries={ENTRIES}
          draft={value}
          onDraftChange={onDraftChange}
          onSend={onSend}
          onKey={vi.fn()}
          onTerminal={vi.fn()}
          onInbox={vi.fn()}
        />,
      ),
    );
    await act(async () => byTestID(renderer, "chat-thread-composer-send").props.onPress());
    expect(onSend).toHaveBeenCalledWith("updated draft");
    expect(value).toBe("updated draft");

    // Confirmed send clears the controlled draft.
    onSend.mockResolvedValueOnce(true);
    await act(async () => byTestID(renderer, "chat-thread-composer-send").props.onPress());
    expect(value).toBe("");
  });
});
