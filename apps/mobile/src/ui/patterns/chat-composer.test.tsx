import { act, createElement, type ReactElement } from "react";
import { Text } from "react-native";
import { type Root, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { byTestID, render, textOf } from "../../test/chat-harness.ts";
import { ChatComposer } from "./chat-composer/ChatComposer.tsx";
import {
  ChatThreadComposer,
  type ChatThreadComposerProps,
} from "./chat-thread/ChatThreadComposer.tsx";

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
    const draftLayout = byTestID(renderer, "composer-draft-layout");
    const row = draftLayout.children.find(
      (child) => typeof child !== "string" && child.props.onLayout,
    );
    return {
      renderer,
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
        const style = draftLayout.props.style as { read: () => { height: number } };
        return style.read().height;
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
