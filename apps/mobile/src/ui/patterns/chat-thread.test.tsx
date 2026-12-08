import { act, type ReactElement } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { ChatThread } from "./chat-thread/ChatThread.tsx";
import type { ChatEntry } from "./chat-thread/chatThreadTypes.ts";
import { RequestCard } from "./request-card/RequestCard.tsx";

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  StyleSheet: { absoluteFill: {} },
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
}));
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
  { kind: "separator", id: "s", label: "新对话", time: "10:12" },
  { kind: "user", id: "u", text: "把 SIGO-13 收尾" },
  { kind: "agent", id: "a", spans: ["已合入 ", { code: "5a993123" }, "。"] },
  {
    kind: "tools",
    id: "t",
    tools: [
      {
        id: "check",
        kind: "command",
        label: "pnpm check",
        summary: "412 passed",
        done: true,
        detail: "lint ✓",
      },
      { id: "think", kind: "thinking", label: "思考 · 12 秒" },
    ],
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
    expect(all(renderer, (props) => props.testID === "request-card-terminal")).toHaveLength(0);
    const option = byTestID(renderer, "request-card-option-2");
    expect(option.props.accessibilityLabel).toBe("2 先等我测完");
    act(() => option.props.onPress());
    expect(onKey).toHaveBeenCalledWith("2");
  });
});

describe("ChatThread（IOSChat）", () => {
  function renderThread(request?: Parameters<typeof ChatThread>[0]["request"]) {
    const handlers = {
      onSend: vi.fn(),
      onKey: vi.fn(),
      onTerminal: vi.fn(),
      onInbox: vi.fn(),
    };
    const renderer = render(<ChatThread entries={ENTRIES} request={request} {...handlers} />);
    return { renderer, ...handlers };
  }

  it("玻璃分段控件：「对话」是当前页，点「终端」回调 onTerminal；对话里没有按键栏", () => {
    const { renderer, onTerminal } = renderThread();
    expect(byTestID(renderer, "chat-thread-view-chat").props.accessibilityState).toEqual({
      selected: true,
    });
    act(() => byTestID(renderer, "chat-thread-view-terminal").props.onPress());
    expect(onTerminal).toHaveBeenCalledOnce();
    expect(all(renderer, (props) => props.testID === "request-card")).toHaveLength(0);
  });

  it("画分隔线、用户气泡、行内代码；工具行默认折叠，点开露出原文", () => {
    const { renderer } = renderThread();
    const messages = byTestID(renderer, "chat-thread-messages");
    expect(textOf(messages)).toContain("新对话 · 10:12");
    expect(textOf(messages)).toContain("把 SIGO-13 收尾");
    expect(textOf(messages)).toContain("已合入 5a993123。");
    const tool = byTestID(renderer, "chat-thread-tool-check");
    expect(tool.props.accessibilityLabel).toBe("pnpm check, 412 passed, Done");
    expect(tool.props.accessibilityState).toEqual({ expanded: false });
    expect(textOf(messages)).not.toContain("lint ✓");
    act(() => tool.props.onPress());
    expect(byTestID(renderer, "chat-thread-tool-check").props.accessibilityState).toEqual({
      expanded: true,
    });
    expect(textOf(byTestID(renderer, "chat-thread-messages"))).toContain("lint ✓");
  });

  it("请求卡片在输入框上方，回调透传；发送去掉首尾空白并清空草稿", () => {
    const { renderer, onKey, onSend } = renderThread({
      waitedSince: 0,
      now: minute,
      question: "推进 done 吗？",
      others: 0,
    });
    act(() => byTestID(renderer, "request-card-key-1").props.onPress());
    expect(onKey).toHaveBeenCalledWith("1");

    const input = byTestID(renderer, "chat-thread-composer-input");
    expect(input.props.placeholder).toBe("Message claude");
    act(() => input.props.onChangeText("  跑一下 check  "));
    act(() => byTestID(renderer, "chat-thread-composer-send").props.onPress());
    expect(onSend).toHaveBeenCalledExactlyOnceWith("跑一下 check");
    expect(byTestID(renderer, "chat-thread-composer-input").props.value).toBe("");
  });
});
