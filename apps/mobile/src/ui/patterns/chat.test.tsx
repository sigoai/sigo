import { act, createElement, type ReactElement } from "react";
import { Text } from "react-native";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { ChatComposer } from "./chat-composer/ChatComposer.tsx";
import {
  ChatThreadComposer,
  type ChatThreadComposerProps,
} from "./chat-thread/ChatThreadComposer.tsx";
import { Bubble } from "./chat/Bubble.tsx";
import { CardSlot, ChatCardRegistryProvider } from "./chat/CardSlot.tsx";
import { ChatSurface, type ChatSurfaceLayout } from "./chat/ChatSurface.tsx";
import type { ChatMessageView } from "./chat/chatTypes.ts";
import { DateDivider } from "./chat/DateDivider.tsx";
import { firstEmojiOf, MessageActions } from "./chat/MessageActions.tsx";
import { MessageRow } from "./chat/MessageRow.tsx";
import { ReactionBar } from "./chat/ReactionBar.tsx";
import { ReplyPreview, ReplyQuote } from "./chat/ReplyPreview.tsx";
import { RichText } from "./chat/RichText.tsx";
import { TriggerPicker } from "./chat/TriggerPicker.tsx";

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

const NOW = new Date("2026-11-24T12:00:00+08:00").getTime();

function render(node: ReactElement): Root {
  const renderer = createRoot({ textComponentTypes: ["Text"] });
  act(() => renderer.render(node));
  return renderer;
}

function byTestID(renderer: Root, testID: string): TestInstance {
  const matches = renderer.container.queryAll((element) => element.props.testID === testID);
  expect(matches).toHaveLength(1);
  return matches[0] as TestInstance;
}

function textOf(node: TestInstance): string {
  return node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
}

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

describe("ChatThreadComposer", () => {
  type Layout = { nativeEvent: { layout: Record<string, number> } };
  const layout = (node: TestInstance, values: Record<string, number>) =>
    act(() =>
      (node.props.onLayout as (event: Layout) => void)({ nativeEvent: { layout: values } }),
    );

  function composer(props: Partial<ChatThreadComposerProps> = {}) {
    const renderer = render(
      <ChatThreadComposer
        testID="composer"
        value=""
        onChangeText={vi.fn()}
        placeholder="Message claude"
        onSend={vi.fn()}
        stopLabel="Stop"
        ready
        sending={false}
        sendingLabel="Uploading image"
        {...props}
      />,
    );
    const pill = byTestID(renderer, "composer-pill");
    const row = pill.children.find((child) => typeof child !== "string" && child.props.onLayout);
    return {
      renderer,
      pill,
      /** Lays the composer out: a 358pt row with a 290pt slot after the 44pt leading control, 22pt lines. */
      measure(draftWidth: number, wrappedHeight: number) {
        const texts = renderer.container.queryAll(
          (element) => element.type === "Text" && element.props.onLayout !== undefined,
        );
        const [line, draft, wrapped] = texts as [TestInstance, TestInstance, TestInstance];
        layout(row as TestInstance, { width: 358 });
        const slot = (row as TestInstance).children.find(
          (child) => typeof child !== "string" && child.props.onLayout,
        ) as TestInstance;
        layout(slot, { x: 44, width: 290 });
        layout(line, { height: 22 });
        layout(draft, { width: draftWidth });
        layout(wrapped, { height: wrappedHeight });
        return slot;
      },
      height: () => {
        const styles = pill.props.style as [object, { read: () => { height: number } }];
        return styles[1].read().height;
      },
      input: () => byTestID(renderer, "composer-input"),
    };
  }

  it("one line sits in a 44pt row between the leading control and Send, which waits for a draft", () => {
    const { renderer, measure, height } = composer();
    const slot = measure(0, 22);
    // Row plus 2pt above and below it.
    expect(height()).toBe(48);
    expect(slot.props.style).toEqual({ flex: 1, height: 44 });
    expect(byTestID(renderer, "composer-send").props.disabled).toBe(true);
  });

  it("a draft wider than its slot lifts above the toolbar row at the full width, the pill growing to fit", () => {
    const onSend = vi.fn();
    const { renderer, measure, height, input } = composer({
      value: "a line long enough to outgrow the slot between the controls",
      onSend,
    });
    // 300pt unwrapped outgrows the 282pt left of the slot's insets; wrapped at the full width it takes two lines.
    const slot = measure(300, 44);
    expect(slot.props.style).toEqual({ flex: 0, width: 0, height: 44 });
    // Two lines (44) plus 6pt above and below, the 52pt toolbar row, and the pill's 2pt edges.
    expect(height()).toBe(2 + 56 + 52 + 2);
    expect(input().props.scrollEnabled).toBe(false);
    const send = byTestID(renderer, "composer-send");
    expect(send.props.disabled).toBe(false);
    act(() => (send.props.onPress as () => void)());
    expect(onSend).toHaveBeenCalledOnce();
  });

  it("a newline always lifts the draft; past four lines the pill stops growing and the text scrolls", () => {
    const { measure, height, input } = composer({ value: "1\n2\n3\n4\n5\n6" });
    const slot = measure(10, 132);
    expect(slot.props.style).toEqual({ flex: 0, width: 0, height: 44 });
    expect(height()).toBe(2 + 88 + 12 + 52 + 2);
    expect(input().props.scrollEnabled).toBe(true);
  });

  it("Stop takes Send's place while given; uploading shows a spinner in Send", () => {
    const onStop = vi.fn();
    const stopping = composer({ onStop });
    expect(
      stopping.renderer.container.queryAll((element) => element.props.testID === "composer-send"),
    ).toHaveLength(0);
    act(() => (byTestID(stopping.renderer, "composer-stop").props.onPress as () => void)());
    expect(onStop).toHaveBeenCalledOnce();

    const uploading = composer({ value: "look", sending: true });
    const send = byTestID(uploading.renderer, "composer-send");
    expect(send.props.accessibilityLabel).toBe("Uploading image");
    expect(send.props.disabled).toBe(true);
    expect(
      uploading.renderer.container.queryAll((element) => element.type === "ActivityIndicator"),
    ).toHaveLength(1);
  });
});

describe("ChatComposer", () => {
  it("空草稿禁用发送；有内容可发送并回调", () => {
    const onSend = vi.fn();
    const renderer = render(
      <ChatComposer
        testID="composer"
        value=""
        onChangeText={vi.fn()}
        placeholder="输入消息"
        onSend={onSend}
        onStop={vi.fn()}
        busy={false}
        ready
        sendLabel="发送"
        stopLabel="停止"
      />,
    );
    const input = byTestID(renderer, "composer-input");
    expect(input.props.accessibilityLabel).toBe("输入消息");
    expect(byTestID(renderer, "composer-send").props).toMatchObject({
      accessibilityState: { disabled: true },
    });

    act(() =>
      renderer.render(
        <ChatComposer
          testID="composer"
          value="你好"
          onChangeText={vi.fn()}
          placeholder="输入消息"
          onSend={onSend}
          onStop={vi.fn()}
          busy={false}
          ready
          sendLabel="发送"
          stopLabel="停止"
        />,
      ),
    );
    act(() => (byTestID(renderer, "composer-send").props.onPress as () => void)());
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("terminal text settings turn off autocorrect, spell check and smart punctuation, and Return never sends", () => {
    const onSend = vi.fn();
    const renderer = render(
      <ChatComposer
        testID="composer"
        value="中文"
        onChangeText={vi.fn()}
        placeholder="Reply"
        onSend={onSend}
        onStop={vi.fn()}
        busy={false}
        ready
        sendLabel="Send"
        stopLabel="Stop"
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        smartPunctuation={false}
      />,
    );
    const input = byTestID(renderer, "composer-input");
    expect(input.props).toMatchObject({
      autoCapitalize: "none",
      autoCorrect: false,
      spellCheck: false,
      smartInsertDelete: false,
      multiline: true,
    });
    // Return inserts a newline or commits marked IME text; only the Send button sends.
    expect(input.props.onSubmitEditing).toBeUndefined();
    expect(input.props.submitBehavior).toBeUndefined();
    // IME and dictation need a plain text keyboard.
    expect(input.props.keyboardType).toBeUndefined();
    expect(input.props.secureTextEntry).toBeUndefined();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("in line mode the keyboard Return key is labeled send and sends; marked IME text never reaches submit", () => {
    const onSend = vi.fn();
    const props = {
      testID: "composer",
      value: "git status",
      onChangeText: vi.fn(),
      placeholder: "Message",
      onSend,
      onStop: vi.fn(),
      busy: false,
      ready: true,
      sendLabel: "Send",
      stopLabel: "Stop",
    };
    const renderer = render(<ChatComposer {...props} returnSends />);
    const input = byTestID(renderer, "composer-input");
    // Submit (not newline) on Return; iOS and Android IMEs commit marked text without a submit event.
    expect(input.props).toMatchObject({ returnKeyType: "send", submitBehavior: "submit" });
    act(() => (input.props.onSubmitEditing as () => void)());
    expect(onSend).toHaveBeenCalledTimes(1);

    act(() => renderer.render(<ChatComposer {...props} returnSends ready={false} />));
    act(() => (byTestID(renderer, "composer-input").props.onSubmitEditing as () => void)());
    expect(onSend).toHaveBeenCalledTimes(1);

    act(() => renderer.render(<ChatComposer {...props} />));
    expect(byTestID(renderer, "composer-input").props.onSubmitEditing).toBeUndefined();
  });

  it("while sending, Send spins, stays on fill-primary, keeps a 44pt target, and blocks repeat sends", () => {
    const onSend = vi.fn();
    const renderer = render(
      <ChatComposer
        testID="composer"
        value="reply"
        onChangeText={vi.fn()}
        placeholder="Message"
        onSend={onSend}
        onStop={vi.fn()}
        busy={false}
        ready
        sending
        returnSends
        sendLabel="Send"
        stopLabel="Stop"
      />,
    );
    const send = byTestID(renderer, "composer-send");
    expect(send.props.accessibilityLabel).toBe("Sending");
    expect(send.props.accessibilityState).toMatchObject({ disabled: true });
    expect(send.props.className).toContain("bg-fill-primary");
    expect(36 + 2 * send.props.hitSlop).toBeGreaterThanOrEqual(44);
    act(() => (byTestID(renderer, "composer-input").props.onSubmitEditing as () => void)());
    expect(onSend).not.toHaveBeenCalled();
  });

  it("readOnly 保留草稿原文但不可编辑、不可发送", () => {
    const renderer = render(
      <ChatComposer
        testID="composer"
        value="未发送的草稿"
        onChangeText={vi.fn()}
        placeholder="终端已失效，草稿不会再发送"
        onSend={vi.fn()}
        onStop={vi.fn()}
        busy={false}
        ready={false}
        readOnly
        sendLabel="发送，终端已失效"
        stopLabel="停止"
      />,
    );
    const input = byTestID(renderer, "composer-input");
    expect(input.props.value).toBe("未发送的草稿");
    expect(input.props.editable).toBe(false);
    expect(byTestID(renderer, "composer-send").props.disabled).toBe(true);
  });

  it("renders inline statusLabel inside the pill between input and send button when provided", () => {
    const withStatus = render(
      <ChatComposer
        testID="composer"
        value="1"
        onChangeText={vi.fn()}
        placeholder="Available once reconnected"
        onSend={vi.fn()}
        onStop={vi.fn()}
        busy={false}
        ready={false}
        statusLabel="Unsent"
        sendLabel="Send, unavailable until connection is restored"
        stopLabel="Stop"
      />,
    );
    const pill = byTestID(withStatus, "composer-pill");
    const status = byTestID(withStatus, "composer-status");
    expect(textOf(status)).toBe("Unsent");

    // Verify order inside the pill: input -> statusLabel -> send button.
    const orderedIds = pill.children
      .flatMap((child) => {
        if (typeof child === "string") return [];
        const id = child.props.testID as string | undefined;
        if (id) return [id];
        return child
          .queryAll((node) => typeof node.props.testID === "string")
          .map((node) => node.props.testID as string);
      })
      .filter(
        (id) => id === "composer-input" || id === "composer-status" || id === "composer-send",
      );
    expect(orderedIds).toEqual(["composer-input", "composer-status", "composer-send"]);
    expect(byTestID(withStatus, "composer-send").props.disabled).toBe(true);

    const withoutStatus = render(
      <ChatComposer
        testID="composer"
        value="1"
        onChangeText={vi.fn()}
        placeholder="Reply"
        onSend={vi.fn()}
        onStop={vi.fn()}
        busy={false}
        ready
        sendLabel="Send"
        stopLabel="Stop"
      />,
    );
    expect(
      withoutStatus.container.queryAll((element) => element.props.testID === "composer-status"),
    ).toHaveLength(0);
  });

  it("busy 时发送键让位给停止键；附件 chip 可移除", () => {
    const onStop = vi.fn();
    const onRemove = vi.fn();
    const onPickUpload = vi.fn();
    const renderer = render(
      <ChatComposer
        testID="composer"
        value="进行中"
        onChangeText={vi.fn()}
        placeholder="输入消息"
        onSend={vi.fn()}
        onStop={onStop}
        busy
        ready
        attachment={{ fileName: "log.txt", detail: "2 KB", note: "将随消息发送", onRemove }}
        onPickUpload={{ label: "添加附件", onPress: onPickUpload }}
        sendLabel="发送"
        stopLabel="停止"
      />,
    );
    expect(
      renderer.container.queryAll((element) => element.props.testID === "composer-send"),
    ).toHaveLength(0);
    act(() => (byTestID(renderer, "composer-stop").props.onPress as () => void)());
    expect(onStop).toHaveBeenCalledTimes(1);
    act(() => (byTestID(renderer, "composer-upload-remove").props.onPress as () => void)());
    expect(onRemove).toHaveBeenCalledTimes(1);
    act(() => (byTestID(renderer, "composer-upload-pick").props.onPress as () => void)());
    expect(onPickUpload).toHaveBeenCalledTimes(1);
    expect(textOf(byTestID(renderer, "composer-upload-note"))).toBe("将随消息发送");
  });

  describe("send options and history (SIGO-718)", () => {
    const base = {
      testID: "composer",
      value: "git commit -m",
      onChangeText: vi.fn(),
      placeholder: "Message",
      onSend: vi.fn(),
      onStop: vi.fn(),
      busy: false,
      ready: true,
      sendLabel: "Send",
      stopLabel: "Stop",
    };
    const menuOf = (renderer: Root) =>
      renderer.container.queryAll((node) => node.props.testID === "composer-send-menu");

    it("long-pressing Send opens the send options; choosing one closes the menu without sending", () => {
      const insert = vi.fn();
      const onSend = vi.fn();
      const renderer = render(
        <ChatComposer
          {...base}
          onSend={onSend}
          sendOptions={[
            { label: "Insert without Enter", detail: "Then type in terminal", onPress: insert },
          ]}
        />,
      );
      expect(menuOf(renderer)).toHaveLength(0);
      act(() => (byTestID(renderer, "composer-send").props.onLongPress as () => void)());
      const menu = byTestID(renderer, "composer-send-menu");
      expect(menu.props).toMatchObject({
        accessibilityRole: "menu",
        accessibilityLabel: "Send options",
      });
      const item = byTestID(renderer, "composer-send-option-0");
      expect(item.props.accessibilityRole).toBe("menuitem");
      expect(textOf(item)).toBe("Insert without EnterThen type in terminal");

      act(() => (item.props.onPress as () => void)());
      expect(insert).toHaveBeenCalledTimes(1);
      expect(onSend).not.toHaveBeenCalled();
      expect(menuOf(renderer)).toHaveLength(0);
    });

    it("screen readers reach the send options as a Send action; a disabled Send offers none", () => {
      const renderer = render(
        <ChatComposer
          {...base}
          sendOptions={[{ label: "Insert without Enter", onPress: vi.fn() }]}
        />,
      );
      const send = byTestID(renderer, "composer-send");
      expect(send.props.accessibilityActions).toEqual([
        { name: "longpress", label: "Send options" },
      ]);
      act(() =>
        (send.props.onAccessibilityAction as (event: object) => void)({
          nativeEvent: { actionName: "longpress" },
        }),
      );
      expect(menuOf(renderer)).toHaveLength(1);

      // The menu closes as soon as sending is no longer possible.
      act(() =>
        renderer.render(
          <ChatComposer
            {...base}
            ready={false}
            sendOptions={[{ label: "Insert without Enter", onPress: vi.fn() }]}
          />,
        ),
      );
      expect(menuOf(renderer)).toHaveLength(0);
      expect(byTestID(renderer, "composer-send").props.onLongPress).toBeUndefined();
    });

    it("History lists recent sends newest first; choosing one hands it back and closes the list", () => {
      const onChoose = vi.fn();
      const load = vi.fn(() => ["git status", "pnpm test"]);
      const renderer = render(
        <ChatComposer
          {...base}
          value=""
          expandable
          history={{ label: "History", listLabel: "Recent sends to this pane", load, onChoose }}
        />,
      );
      act(() => (byTestID(renderer, "composer-expand").props.onPress as () => void)());
      const button = () => byTestID(renderer, "composer-history");
      expect(button().props).toMatchObject({
        accessibilityRole: "button",
        accessibilityLabel: "History",
        accessibilityState: { expanded: false },
      });
      expect(load).not.toHaveBeenCalled();

      act(() => (button().props.onPress as () => void)());
      expect(button().props.accessibilityState).toEqual({ expanded: true });
      const list = byTestID(renderer, "composer-history-list");
      expect(list.props).toMatchObject({
        accessibilityRole: "menu",
        accessibilityLabel: "Recent sends to this pane",
      });
      expect(textOf(byTestID(renderer, "composer-history-item-0"))).toBe("git status");
      expect(textOf(byTestID(renderer, "composer-history-item-1"))).toBe("pnpm test");

      act(() => (byTestID(renderer, "composer-history-item-1").props.onPress as () => void)());
      expect(onChoose).toHaveBeenCalledExactlyOnceWith("pnpm test");
      expect(
        renderer.container.queryAll((node) => node.props.testID === "composer-history-list"),
      ).toHaveLength(0);
    });

    it("History says when the pane has no sends yet, and closes when pressed again", () => {
      const renderer = render(
        <ChatComposer
          {...base}
          value={"git status\n"}
          expandable
          history={{
            label: "History",
            listLabel: "Recent sends to this pane",
            load: () => [],
            onChoose: vi.fn(),
          }}
        />,
      );
      act(() => (byTestID(renderer, "composer-history").props.onPress as () => void)());
      expect(textOf(byTestID(renderer, "composer-history-list"))).toBe("No sends yet");
      act(() => (byTestID(renderer, "composer-history").props.onPress as () => void)());
      expect(
        renderer.container.queryAll((node) => node.props.testID === "composer-history-list"),
      ).toHaveLength(0);
    });
  });
});

describe("ChatComposer expanded message box (decision 0128 section 5)", () => {
  const base = {
    testID: "composer",
    onChangeText: vi.fn(),
    placeholder: "Message",
    onStop: vi.fn(),
    busy: false,
    ready: true,
    sendLabel: "Send",
    stopLabel: "Stop",
    expandable: true,
    returnSends: true,
    history: {
      label: "History",
      listLabel: "Recent sends to this pane",
      load: () => [],
      onChoose: vi.fn(),
    },
  };
  const has = (renderer: Root, testID: string) =>
    renderer.container.queryAll((node) => node.props.testID === testID).length > 0;

  it("expands on request: Return then inserts a newline, Send sends the same draft, and History is in its toolbar", () => {
    const onSend = vi.fn();
    const renderer = render(<ChatComposer {...base} value="git status" onSend={onSend} />);
    expect(byTestID(renderer, "composer-input").props.returnKeyType).toBe("send");
    expect(has(renderer, "composer-history")).toBe(false);

    const expand = byTestID(renderer, "composer-expand");
    expect(expand.props).toMatchObject({
      accessibilityRole: "button",
      accessibilityLabel: "Expand message box",
    });
    act(() => (expand.props.onPress as () => void)());

    const input = byTestID(renderer, "composer-input");
    expect(input.props.value).toBe("git status");
    expect(input.props.onSubmitEditing).toBeUndefined();
    expect(input.props.returnKeyType).toBeUndefined();
    expect(byTestID(renderer, "composer-toolbar").props).toMatchObject({
      accessibilityRole: "toolbar",
      accessibilityLabel: "Message tools",
    });
    expect(has(renderer, "composer-history")).toBe(true);
    act(() => (byTestID(renderer, "composer-send").props.onPress as () => void)());
    expect(onSend).toHaveBeenCalledTimes(1);

    act(() => (byTestID(renderer, "composer-collapse").props.onPress as () => void)());
    expect(byTestID(renderer, "composer-input").props.returnKeyType).toBe("send");
    expect(has(renderer, "composer-toolbar")).toBe(false);
  });

  it("a draft with a newline (a multi-line paste) opens expanded and stays expanded until it is one line", () => {
    const renderer = render(<ChatComposer {...base} value={"one\ntwo"} onSend={vi.fn()} />);
    expect(has(renderer, "composer-toolbar")).toBe(true);
    expect(has(renderer, "composer-collapse")).toBe(false);
    expect(byTestID(renderer, "composer-input").props.onSubmitEditing).toBeUndefined();

    act(() => renderer.render(<ChatComposer {...base} value="one" onSend={vi.fn()} />));
    expect(has(renderer, "composer-toolbar")).toBe(false);
  });

  it("a composer that is not expandable keeps one shape and offers no expand control", () => {
    const renderer = render(
      <ChatComposer {...base} expandable={false} value={"one\ntwo"} onSend={vi.fn()} />,
    );
    expect(has(renderer, "composer-expand")).toBe(false);
    expect(has(renderer, "composer-toolbar")).toBe(false);
  });

  it("shows the answer slot above the input at line height only", () => {
    const answers = <Text testID="answer-chips">1. Yes</Text>;
    const renderer = render(<ChatComposer {...base} value="" onSend={vi.fn()} answers={answers} />);
    expect(has(renderer, "answer-chips")).toBe(true);
    act(() => (byTestID(renderer, "composer-expand").props.onPress as () => void)());
    expect(has(renderer, "answer-chips")).toBe(false);
  });

  it("reports how much taller than one line the input area grew", () => {
    const onInputGrowth = vi.fn();
    const renderer = render(
      <ChatComposer {...base} value="" onSend={vi.fn()} onInputGrowth={onInputGrowth} />,
    );
    const area = byTestID(renderer, "composer-input-area");
    act(() =>
      (area.props.onLayout as (event: object) => void)({
        nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 48 } },
      }),
    );
    act(() =>
      (area.props.onLayout as (event: object) => void)({
        nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 180 } },
      }),
    );
    expect(onInputGrowth.mock.calls).toEqual([[0], [132]]);
  });
});

function messageView(overrides: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    id: "m1",
    seq: 1,
    author: { kind: "human", id: "u1" },
    content: [
      { type: "text", text: [{ kind: "paragraph", inlines: [{ kind: "text", text: "你好" }] }] },
    ],
    replyTo: null,
    reactions: [],
    status: "sent",
    edited: false,
    removed: null,
    underReview: null,
    createdAt: "2026-11-24T09:00:00+08:00",
    ...overrides,
  };
}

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
