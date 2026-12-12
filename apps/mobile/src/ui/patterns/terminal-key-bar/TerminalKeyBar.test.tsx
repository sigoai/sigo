import { act, type ReactElement } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { TerminalKeyBar } from "./TerminalKeyBar.tsx";
import { DEFAULT_TERMINAL_MODES } from "./terminalModes.ts";

const { appStateHandlers } = vi.hoisted(() => ({
  appStateHandlers: [] as ((state: string) => void)[],
}));

vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_event: string, handler: (state: string) => void) => {
      appStateHandlers.push(handler);
      return { remove: vi.fn() };
    },
  },
  Pressable: "Pressable",
  StyleSheet: { absoluteFill: {} },
  Text: "Text",
  View: "View",
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("react-native-reanimated", async () => {
  const { createReanimatedMock } = await import("../../../test/reanimated.ts");
  return createReanimatedMock();
});
vi.mock("../../../platform/theme/useThemeColors.ts", () => ({
  useThemeColors: () => ({ fg: "#FG", accent: "#ACCENT" }),
}));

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

function press(renderer: Root, testID: string): void {
  act(() => (byTestID(renderer, testID).props.onPress as () => void)());
}

describe("TerminalKeyBar", () => {
  it("第 1 页按 esc / Tab / 退格送真实字节，右侧回车独立发送", () => {
    const onKeys = vi.fn();
    const renderer = render(<TerminalKeyBar onKeys={onKeys} />);

    press(renderer, "terminal-key-bar-escape");
    expect(onKeys).toHaveBeenLastCalledWith([0x1b]);
    press(renderer, "terminal-key-bar-tab");
    expect(onKeys).toHaveBeenLastCalledWith([0x09]);
    press(renderer, "terminal-key-bar-shift-tab");
    expect(onKeys).toHaveBeenLastCalledWith([0x1b, 0x5b, 0x5a]);
    press(renderer, "terminal-key-bar-backspace");
    expect(onKeys).toHaveBeenLastCalledWith([0x7f]);
    press(renderer, "terminal-key-bar-enter");
    expect(onKeys).toHaveBeenLastCalledWith([0x0d]);

    act(() => renderer.unmount());
  });

  it("with the input switch, the switch leads the row in place of the trailing Enter key, as on the board", () => {
    const onKeys = vi.fn();
    const onPress = vi.fn();
    const renderer = render(
      <TerminalKeyBar onKeys={onKeys} inputSwitch={{ way: "messageBox", onPress }} />,
    );

    const inputSwitch = byTestID(renderer, "terminal-key-bar-switch");
    expect(inputSwitch.props.accessibilityLabel).toBe("Type in terminal");
    press(renderer, "terminal-key-bar-switch");
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onKeys).not.toHaveBeenCalled();
    expect(
      renderer.container.queryAll((element) => element.props.testID === "terminal-key-bar-enter"),
    ).toHaveLength(0);

    act(() =>
      renderer.render(
        <TerminalKeyBar onKeys={onKeys} disabled inputSwitch={{ way: "directTyping", onPress }} />,
      ),
    );
    const back = byTestID(renderer, "terminal-key-bar-switch");
    expect(back.props.accessibilityLabel).toBe("Use message box");
    // Switching never needs control, so it stays available while the keys are disabled.
    expect(back.props.disabled).toBeFalsy();

    act(() => renderer.unmount());
  });

  it("修饰键点一下变亮，下一个键生效后自动松开", () => {
    const onKeys = vi.fn();
    const renderer = render(<TerminalKeyBar onKeys={onKeys} />);

    press(renderer, "terminal-key-bar-control");
    expect(byTestID(renderer, "terminal-key-bar-control").props.accessibilityState).toMatchObject({
      selected: true,
    });
    press(renderer, "terminal-key-bar-backspace");
    expect(onKeys).toHaveBeenLastCalledWith([0x08]);
    expect(byTestID(renderer, "terminal-key-bar-control").props.accessibilityState).toMatchObject({
      selected: false,
    });

    press(renderer, "terminal-key-bar-alternate");
    press(renderer, "terminal-key-bar-tab");
    expect(onKeys).toHaveBeenLastCalledWith([0x1b, 0x09]);

    act(() => renderer.unmount());
  });

  it("翻页到控制键与符号页；翻页会清掉修饰锁", () => {
    const onKeys = vi.fn();
    const renderer = render(<TerminalKeyBar onKeys={onKeys} />);

    press(renderer, "terminal-key-bar-page");
    press(renderer, "terminal-key-bar-ctrl-c");
    expect(onKeys).toHaveBeenLastCalledWith([0x03]);

    press(renderer, "terminal-key-bar-page");
    press(renderer, "terminal-key-bar-pipe");
    expect(onKeys).toHaveBeenLastCalledWith([0x7c]);
    press(renderer, "terminal-key-bar-underscore");
    expect(onKeys).toHaveBeenLastCalledWith([0x5f]);

    press(renderer, "terminal-key-bar-page");
    expect(byTestID(renderer, "terminal-key-bar-page").props.accessibilityLabel).toBe(
      "Terminal keys page 1 of 3, tap to switch to page 2",
    );

    act(() => renderer.unmount());
  });

  it("方向控制用访问动作发 CSI；禁用后不再发", () => {
    const onKeys = vi.fn();
    const renderer = render(<TerminalKeyBar onKeys={onKeys} />);
    const arrows = byTestID(renderer, "terminal-key-bar-arrows");
    act(() =>
      (arrows.props.onAccessibilityAction as (event: unknown) => void)({
        nativeEvent: { actionName: "up" },
      }),
    );
    expect(onKeys).toHaveBeenLastCalledWith([0x1b, 0x5b, 0x41]);

    act(() => renderer.unmount());

    const disabled = render(<TerminalKeyBar disabled onKeys={onKeys} />);
    press(disabled, "terminal-key-bar-escape");
    expect(onKeys).toHaveBeenCalledTimes(1);
    act(() => disabled.unmount());
  });

  it("DECCKM 应用光标模式透传到方向键；kitty 模式透传到 Ctrl+Tab", () => {
    const onKeys = vi.fn();
    const renderer = render(
      <TerminalKeyBar
        modes={{ ...DEFAULT_TERMINAL_MODES, applicationCursorKeys: true }}
        onKeys={onKeys}
      />,
    );
    act(() =>
      (
        byTestID(renderer, "terminal-key-bar-arrows").props.onAccessibilityAction as (
          event: unknown,
        ) => void
      )({ nativeEvent: { actionName: "up" } }),
    );
    expect(onKeys).toHaveBeenLastCalledWith([0x1b, 0x4f, 0x41]);
    act(() => renderer.unmount());

    const kitty = render(
      <TerminalKeyBar
        modes={{ ...DEFAULT_TERMINAL_MODES, kittyKeyboardFlags: 1 }}
        onKeys={onKeys}
      />,
    );
    press(kitty, "terminal-key-bar-control");
    press(kitty, "terminal-key-bar-tab");
    expect(onKeys).toHaveBeenLastCalledWith(
      Array.from({ length: 6 }, (_, index) => "\x1b[9;5u".charCodeAt(index)),
    );
    act(() => kitty.unmount());
  });

  it("分页是 44pt 高的实际命中区，方向键补到 44pt", () => {
    const renderer = render(<TerminalKeyBar onKeys={vi.fn()} />);
    expect(byTestID(renderer, "terminal-key-bar-page").props.className).toContain("h-[44px]");
    const arrows = byTestID(renderer, "terminal-key-bar-arrows");
    expect(36 + 2 * arrows.props.hitSlop).toBeGreaterThanOrEqual(44);
    act(() => renderer.unmount());
  });

  it("退格按住重复由按下 / 松开控制，松开后不会再补发", () => {
    const onKeys = vi.fn();
    const renderer = render(<TerminalKeyBar onKeys={onKeys} />);
    const backspace = byTestID(renderer, "terminal-key-bar-backspace");
    act(() => (backspace.props.onPressIn as () => void)());
    expect(onKeys).toHaveBeenCalledTimes(1);
    act(() => (backspace.props.onPressOut as () => void)());
    act(() => (backspace.props.onPress as () => void)());
    expect(onKeys).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
  });

  it("按下已发送只跳过同一个键，别的键和后台恢复后的第一下照常发送", () => {
    const onKeys = vi.fn();
    const renderer = render(<TerminalKeyBar onKeys={onKeys} />);
    act(() => (byTestID(renderer, "terminal-key-bar-backspace").props.onPressIn as () => void)());
    expect(onKeys).toHaveBeenCalledTimes(1);
    // Multi-touch: pressing another key after holding backspace must not swallow its onPress.
    press(renderer, "terminal-key-bar-tab");
    expect(onKeys).toHaveBeenLastCalledWith([0x09]);
    expect(onKeys).toHaveBeenCalledTimes(2);
    act(() => renderer.unmount());

    // Backgrounding cancels the press; the first key press (non-repeat) after returning to foreground must fire.
    const background = render(<TerminalKeyBar onKeys={onKeys} />);
    act(() => (byTestID(background, "terminal-key-bar-backspace").props.onPressIn as () => void)());
    expect(onKeys).toHaveBeenCalledTimes(3);
    act(() => appStateHandlers.at(-1)?.("background"));
    press(background, "terminal-key-bar-tab");
    expect(onKeys).toHaveBeenLastCalledWith([0x09]);
    expect(onKeys).toHaveBeenCalledTimes(4);
    act(() => background.unmount());
  });

  it("禁用再启用后不残留按下记录", () => {
    const onKeys = vi.fn();
    const renderer = render(<TerminalKeyBar onKeys={onKeys} />);
    act(() => (byTestID(renderer, "terminal-key-bar-backspace").props.onPressIn as () => void)());
    expect(onKeys).toHaveBeenCalledTimes(1);
    act(() => renderer.render(<TerminalKeyBar disabled onKeys={onKeys} />));
    act(() => renderer.render(<TerminalKeyBar onKeys={onKeys} />));
    press(renderer, "terminal-key-bar-tab");
    expect(onKeys).toHaveBeenLastCalledWith([0x09]);
    act(() => renderer.unmount());
  });

  it("initialPage 直接打开第 2 / 3 页，initialModifiers 预置修饰锁", () => {
    const second = render(<TerminalKeyBar initialPage={1} onKeys={vi.fn()} />);
    expect(byTestID(second, "terminal-key-bar-ctrl-c")).toBeDefined();
    expect(byTestID(second, "terminal-key-bar-page").props.accessibilityLabel).toBe(
      "Terminal keys page 2 of 3, tap to switch to page 3",
    );
    act(() => second.unmount());

    const third = render(<TerminalKeyBar initialPage={2} onKeys={vi.fn()} />);
    expect(byTestID(third, "terminal-key-bar-pipe")).toBeDefined();
    expect(byTestID(third, "terminal-key-bar-page").props.accessibilityLabel).toBe(
      "Terminal keys page 3 of 3, tap to switch to page 1",
    );
    act(() => third.unmount());

    const onKeys = vi.fn();
    const locked = render(
      <TerminalKeyBar initialModifiers={{ ctrl: false, alt: true }} onKeys={onKeys} />,
    );
    expect(byTestID(locked, "terminal-key-bar-alternate").props.accessibilityState).toMatchObject({
      selected: true,
    });
    press(locked, "terminal-key-bar-tab");
    expect(onKeys).toHaveBeenLastCalledWith([0x1b, 0x09]);
    expect(byTestID(locked, "terminal-key-bar-alternate").props.accessibilityState).toMatchObject({
      selected: false,
    });
    act(() => locked.unmount());
  });
});
