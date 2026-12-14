import { act, createElement, type ReactElement } from "react";
import { Text } from "react-native";
import { type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { Bubble } from "./chat/Bubble.tsx";
import { CardSlot, ChatCardRegistryProvider } from "./chat/CardSlot.tsx";
import { ChatSurface, type ChatSurfaceLayout } from "./chat/ChatSurface.tsx";
import { DateDivider } from "./chat/DateDivider.tsx";
import { firstEmojiOf, MessageActions } from "./chat/MessageActions.tsx";
import { MessageRow } from "./chat/MessageRow.tsx";
import { ReactionBar } from "./chat/ReactionBar.tsx";
import { ReplyPreview, ReplyQuote } from "./chat/ReplyPreview.tsx";
import { RichText } from "./chat/RichText.tsx";
import { TriggerPicker } from "./chat/TriggerPicker.tsx";
import { byTestID, messageView, NOW, render, textOf } from "../../test/chat-harness.ts";

vi.mock("react-native-reanimated", async () =>
  (await import("../../test/reanimated.ts")).createReanimatedMock(),
);
vi.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  default: function Swipeable({ children, testID }: { children: ReactElement; testID?: string }) {
    return createElement("Swipeable", { testID }, children);
  },
}));

vi.mock("react-native", () => ({
  ActivityIndicator: "ActivityIndicator",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  Text: "Text",
  TextInput: "TextInput",
  View: "View",
  Platform: { OS: "ios" },
  StyleSheet: { absoluteFill: {} },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
vi.mock("../../platform/theme/elevation.ts", () => ({
  useElevations: () => ({ floating: "0px 8px 30px black" }),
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

describe("Bubble / ChatSurface", () => {
  it("Bubble 自己靠右主色、对方靠左卡色；发送中半透明", () => {
    const mine = render(
      <Bubble mine testID="bubble">
        <Text>我</Text>
      </Bubble>,
    );
    const mineNode = byTestID(mine, "bubble");
    expect(mineNode.props.className).toContain("self-end");
    expect(mineNode.props.className).toContain("bg-fill-primary");

    const theirs = render(
      <Bubble mine={false} dimmed testID="bubble">
        <Text>对方</Text>
      </Bubble>,
    );
    const theirsNode = byTestID(theirs, "bubble");
    expect(theirsNode.props.className).toContain("self-start");
    expect(theirsNode.props.className).toContain("opacity-60");
  });

  it("ChatSurface hands the list the footer height, estimated then measured, and how far it sinks under the keyboard", () => {
    let seen: ChatSurfaceLayout | undefined;
    const renderer = render(
      <ChatSurface footer={<Text>输入</Text>} footerKeyboardInset={22}>
        {(layout) => {
          seen = layout;
          return <Text>list</Text>;
        }}
      </ChatSurface>,
    );
    expect(seen?.footerOverlap.value).toBe(102);
    expect(seen?.keyboardOffset).toBe(22);
    const footerBox = byTestID(renderer, "chat-surface-footer").children[0];
    act(() =>
      ((footerBox as TestInstance).props.onLayout as (event: unknown) => void)({
        nativeEvent: { layout: { height: 140 } },
      }),
    );
    expect(seen?.footerOverlap.value).toBe(140);
  });
});

describe("DateDivider", () => {
  it("按 now 显示今天", () => {
    const renderer = render(
      <DateDivider
        mark={{ messageId: "m1", iso: "2026-11-24T09:00:00+08:00", withDay: true }}
        now={NOW}
      />,
    );
    expect(textOf(byTestID(renderer, "chat-date-divider"))).toBe("Today");
  });
});

describe("ReactionBar", () => {
  it("点表情回调；mine 是 selected；readOnly 按不动", () => {
    const onReact = vi.fn();
    const renderer = render(
      <ReactionBar
        reactions={[{ emoji: "👍", count: 2, mine: true }]}
        readOnly={false}
        onReact={onReact}
      />,
    );
    const reaction = byTestID(renderer, "chat-reaction-👍");
    expect(reaction.props.accessibilityLabel).toBe("React with 👍");
    expect(reaction.props.accessibilityState).toMatchObject({ selected: true });
    act(() => (reaction.props.onPress as () => void)());
    expect(onReact).toHaveBeenCalledWith("👍");

    const readOnly = render(
      <ReactionBar
        reactions={[{ emoji: "👍", count: 2, mine: false }]}
        readOnly
        onReact={vi.fn()}
      />,
    );
    expect(byTestID(readOnly, "chat-reaction-👍").props.disabled).toBe(true);
  });
});

describe("TriggerPicker", () => {
  it("加载态 / 空态 / 选项点按与选中标记", () => {
    const onPick = vi.fn();
    const loading = render(<TriggerPicker testID="picker" options={[]} loading onPick={onPick} />);
    expect(textOf(byTestID(loading, "picker-loading"))).toBe("Loading…");

    const empty = render(
      <TriggerPicker testID="picker" options={[]} emptyText="没有匹配项" onPick={onPick} />,
    );
    expect(textOf(byTestID(empty, "picker-empty"))).toBe("没有匹配项");

    const option = render(
      <TriggerPicker
        testID="picker"
        options={[{ id: "a", label: "Alice", hint: "@alice", selected: true }]}
        onPick={onPick}
      />,
    );
    const row = byTestID(option, "picker-option-a");
    expect(row.props.accessibilityState).toMatchObject({ selected: true });
    act(() => (row.props.onPress as () => void)());
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
  });
});

describe("ReplyPreview / ReplyQuote", () => {
  it("引用摘录在目标不可用时给占位", () => {
    const renderer = render(
      <ReplyQuote reply={{ id: null, authorId: "u", excerpt: null, removed: true }} mine={false} />,
    );
    expect(textOf(byTestID(renderer, "chat-reply-quote"))).toBe("Message unavailable");
  });

  it("回复条显示作者与摘录，取消回调", () => {
    const onCancel = vi.fn();
    const renderer = render(<ReplyPreview authorName="Alice" excerpt="你好" onCancel={onCancel} />);
    expect(textOf(byTestID(renderer, "chat-reply-preview"))).toContain("Reply to Alice: 你好");
    act(() => (byTestID(renderer, "chat-reply-cancel").props.onPress as () => void)());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("RichText", () => {
  it("段落 / 标题 / 列表 / 表格都按块渲染", () => {
    const renderer = render(
      <RichText
        text={[
          { kind: "paragraph", inlines: [{ kind: "text", text: "正文" }] },
          { kind: "heading", inlines: [{ kind: "bold", text: "标题" }] },
          {
            kind: "list",
            ordered: true,
            items: [{ marker: "1", inlines: [{ kind: "text", text: "第一项" }] }],
          },
          {
            kind: "table",
            align: ["left"],
            header: [[{ kind: "text", text: "列" }]],
            rows: [[[{ kind: "text", text: "值" }]]],
          },
        ]}
      />,
    );
    const text = textOf(byTestID(renderer, "chat-rich-text"));
    expect(text).toContain("正文");
    expect(text).toContain("标题");
    expect(text).toContain("1.");
    expect(text).toContain("第一项");
    expect(text).toContain("列");
    expect(text).toContain("值");
  });

  it("可点 entity 只在允许时渲染为按钮并回调；self mention 有独立锚点", () => {
    const onOpenEntity = vi.fn();
    const renderer = render(
      <RichText
        text={[
          {
            kind: "paragraph",
            inlines: [
              {
                kind: "entity",
                text: "链接",
                entity: { kind: "link", start: 0, end: 2, href: "https://example.test" },
              },
              {
                kind: "entity",
                text: "@me",
                entity: {
                  kind: "mention",
                  start: 3,
                  end: 6,
                  target: { kind: "user", id: "me" },
                  self: true,
                },
              },
            ],
          },
        ]}
        onOpenEntity={onOpenEntity}
      />,
    );
    const link = byTestID(renderer, "chat-entity-link");
    expect(link.props.accessibilityRole).toBe("link");
    act(() => (link.props.onPress as () => void)());
    expect(onOpenEntity).toHaveBeenCalledWith(expect.objectContaining({ kind: "link" }));
    expect(byTestID(renderer, "chat-mention-self")).toBeDefined();
  });
});

describe("MessageActions", () => {
  it("动作行先关闭再回调；快捷表情走 onReact", () => {
    const onAction = vi.fn();
    const onReact = vi.fn();
    const onClose = vi.fn();
    const renderer = render(
      <MessageActions
        actions={["copy", "reply", "react"]}
        reactions={[]}
        quickReactions={["👍"]}
        onAction={onAction}
        onReact={onReact}
        onClose={onClose}
      />,
    );
    act(() => (byTestID(renderer, "chat-action-copy").props.onPress as () => void)());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith("copy");
    act(() => (byTestID(renderer, "chat-react-👍").props.onPress as () => void)());
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onReact).toHaveBeenCalledWith("👍");
  });

  it("只有 discard 时只显示删除", () => {
    const renderer = render(
      <MessageActions
        actions={["discard"]}
        reactions={[]}
        quickReactions={["👍"]}
        onAction={vi.fn()}
        onReact={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(byTestID(renderer, "chat-action-discard")).toBeDefined();
    expect(
      renderer.container.queryAll((element) => element.props.testID === "chat-react-👍"),
    ).toHaveLength(0);
  });
});

describe("firstEmojiOf", () => {
  it("取首个表情簇（含变体 / 肤色 / ZWJ）", () => {
    expect(firstEmojiOf("👍🏽ok")).toBe("👍🏽");
    expect(firstEmojiOf("👨‍👩‍👧x")).toBe("👨‍👩‍👧");
    expect(firstEmojiOf("  ")).toBeNull();
  });
});

describe("CardSlot", () => {
  it("按 kind 取注册渲染器；未注册的 kind 走兜底，缺省不画", () => {
    const renderer = render(
      <ChatCardRegistryProvider
        registry={{
          renderers: {
            "terminal/info": (payload) => <Text testID="card-info">{JSON.stringify(payload)}</Text>,
          },
          fallback: (kind) => <Text testID="card-fallback">{kind}</Text>,
        }}
      >
        <CardSlot kind="terminal/info" payload={{ terminal: "t1" }} />
        <CardSlot kind="other/kind" payload={null} />
      </ChatCardRegistryProvider>,
    );
    expect(textOf(byTestID(renderer, "card-info"))).toBe('{"terminal":"t1"}');
    expect(textOf(byTestID(renderer, "card-fallback"))).toBe("other/kind");

    const bare = render(<CardSlot kind="other/kind" payload={null} />);
    expect(
      bare.container.queryAll((element) => element.props.testID === "card-fallback"),
    ).toHaveLength(0);
  });
});

describe("MessageRow", () => {
  it("自己的消息靠右；有菜单动作时长按开动作菜单", () => {
    const onOpenActions = vi.fn();
    const onReact = vi.fn();
    const renderer = render(
      <MessageRow
        message={messageView()}
        mine
        actions={["reply", "react"]}
        onAction={vi.fn()}
        onReact={onReact}
        onOpenActions={onOpenActions}
      />,
    );
    expect(byTestID(renderer, "chat-message-m1").props.className).toContain("items-end");
    expect(textOf(byTestID(renderer, "chat-bubble"))).toBe("你好");
    const longPress = renderer.container.queryAll(
      (element) => element.props.accessibilityLabel === "Message actions",
    );
    expect(longPress).toHaveLength(1);
    act(() => (longPress[0]?.props.onLongPress as () => void)());
    expect(onOpenActions).toHaveBeenCalledTimes(1);
  });

  it("只有 retry 时不挂长按菜单；失败与撤回、待审各有状态行", () => {
    const onlyRetry = render(
      <MessageRow
        message={messageView({ status: "failed" })}
        mine={false}
        actions={["retry"]}
        onAction={vi.fn()}
        onReact={vi.fn()}
      />,
    );
    expect(
      onlyRetry.container.queryAll(
        (element) => element.props.accessibilityLabel === "Message actions",
      ),
    ).toHaveLength(0);
    expect(textOf(byTestID(onlyRetry, "chat-message-retry"))).toBe("Not sent, tap to retry");

    const rejected = render(
      <MessageRow
        message={messageView({ status: "rejected" })}
        mine={false}
        actions={[]}
        onAction={vi.fn()}
        onReact={vi.fn()}
      />,
    );
    expect(textOf(byTestID(rejected, "chat-message-rejected"))).toBe(
      "Not delivered. This message could not be sent.",
    );

    const removed = render(
      <MessageRow
        message={messageView({ removed: "author" })}
        mine
        actions={[]}
        onAction={vi.fn()}
        onReact={vi.fn()}
      />,
    );
    expect(textOf(byTestID(removed, "chat-message-removed"))).toBe("Message removed");

    const hidden = render(
      <MessageRow
        message={messageView({ underReview: "hidden" })}
        mine={false}
        actions={[]}
        onAction={vi.fn()}
        onReact={vi.fn()}
      />,
    );
    expect(
      hidden.container.queryAll((element) =>
        element.children.includes("This message is under review."),
      ),
    ).toHaveLength(1);
  });
});
