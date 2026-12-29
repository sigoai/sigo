import { act, createElement, useImperativeHandle, type ReactElement, type Ref } from "react";
import { createRoot, type Root, type TestInstance } from "test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";

import { arrowPadLeft, TerminalArrowPad } from "./TerminalArrowPad.tsx";
import { TerminalKeyBar, type TerminalKeyBarProps } from "./TerminalKeyBar.tsx";
import { TERMINAL_KEY_PAGES } from "./terminalKeys.ts";

const { appStateHandlers, scrollTo } = vi.hoisted(() => ({
  scrollTo: vi.fn(),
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
  ScrollView: ({ ref, ...props }: { ref?: Ref<unknown> } & Record<string, unknown>) => {
    useImperativeHandle(ref, () => ({ scrollTo }));
    return createElement("ScrollView", props);
  },
  StyleSheet: { absoluteFill: {} },
  Text: "Text",
  View: "View",
}));
vi.mock("@expo/vector-icons", () => ({ Ionicons: "Ionicons" }));
vi.mock("react-native-reanimated", async () => {
  const { createReanimatedMock } = await import("../../../test/reanimated.ts");
  return createReanimatedMock();
});
vi.mock("../../../platform/theme/elevation.ts", () => ({ useElevations: () => ({}) }));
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

function renderBar(props: Partial<TerminalKeyBarProps> = {}) {
  const handlers = {
    onKey: vi.fn(),
    onArrows: vi.fn(),
    onToggleKeyboard: vi.fn(),
    onToggleMessageBox: vi.fn(),
  };
  const renderer = render(
    <TerminalKeyBar keyboardUp={false} messageBoxOpen={false} {...handlers} {...props} />,
  );
  act(() =>
    byTestID(renderer, "terminal-key-bar-keys").props.onLayout({
      nativeEvent: { layout: { width: 240 } },
    }),
  );
  return { renderer, ...handlers };
}

afterEach(() => vi.useRealTimers());

describe("TerminalKeyBar", () => {
  it("reports the pressed key and leaves encoding to the caller", () => {
    const { renderer, onKey } = renderBar({ enter: true });
    press(renderer, "terminal-key-bar-escape");
    press(renderer, "terminal-key-bar-control");
    press(renderer, "terminal-key-bar-home");
    press(renderer, "terminal-key-bar-enter");
    expect(onKey.mock.calls.map(([key]) => (key as { id: string }).id)).toEqual([
      "escape",
      "control",
      "home",
      "enter",
    ]);
  });

  it("opens the arrow pad at the arrows key, the last of six on page 1", () => {
    const { renderer, onKey, onArrows } = renderBar();
    press(renderer, "terminal-key-bar-arrows");
    // 240 wide with 6 on each side: six 38-wide slots, the last one centered at 6 + 5.5 * 38.
    expect(onArrows).toHaveBeenCalledExactlyOnceWith(215);
    expect(onKey).not.toHaveBeenCalled();
  });

  it("shows a locked modifier", () => {
    const { renderer } = renderBar({ modifiers: { ctrl: true, alt: false } });
    const selected = (id: string) =>
      byTestID(renderer, `terminal-key-bar-${id}`).props.accessibilityState.selected;
    expect(selected("control")).toBe(true);
    expect(selected("alternate")).toBe(false);
  });

  it("pages by swiping, and names the page it is on", () => {
    const { renderer } = renderBar();
    const label = () => byTestID(renderer, "terminal-key-bar-keys").props.accessibilityLabel;
    expect(label()).toBe("Terminal keys, page 1 of 3");
    act(() =>
      byTestID(renderer, "terminal-key-bar-pager").props.onScroll({
        nativeEvent: { contentOffset: { x: 480 } },
      }),
    );
    expect(label()).toBe("Terminal keys, page 3 of 3");

    // The bar grows when Enter goes away; the same page stays in view.
    act(() =>
      byTestID(renderer, "terminal-key-bar-keys").props.onLayout({
        nativeEvent: { layout: { width: 280 } },
      }),
    );
    expect(scrollTo).toHaveBeenLastCalledWith({ x: 560, animated: false });
  });

  it("shows all keys in one row once the bar is 760 wide, and pages again below that", () => {
    const { renderer, onArrows } = renderBar();
    const label = () => byTestID(renderer, "terminal-key-bar-keys").props.accessibilityLabel;
    const layout = (id: string, width: number) =>
      act(() => byTestID(renderer, id).props.onLayout({ nativeEvent: { layout: { width } } }));
    void layout("terminal-key-bar", 759);
    expect(label()).toBe("Terminal keys, page 1 of 3");
    void layout("terminal-key-bar", 760);
    void layout("terminal-key-bar-keys", 630);
    expect(label()).toBe("Terminal keys");
    press(renderer, "terminal-key-bar-arrows");
    // The sixth of all the keys, not of its page.
    const count = TERMINAL_KEY_PAGES.flatMap(({ keys }) => keys).length;
    expect(onArrows).toHaveBeenCalledExactlyOnceWith(6 + (618 * 5.5) / count);
    void layout("terminal-key-bar", 700);
    expect(label()).toBe("Terminal keys, page 1 of 3");
  });

  it("does not close the keyboard when a key is pressed", () => {
    const { renderer } = renderBar();
    expect(byTestID(renderer, "terminal-key-bar-pager").props.keyboardShouldPersistTaps).toBe(
      "always",
    );
  });

  it("names both buttons by what they do now, and shows Enter only when asked", () => {
    const labels = (props: Partial<TerminalKeyBarProps>) => {
      const { renderer } = renderBar(props);
      return ["keyboard", "message-box"].map(
        (id) => byTestID(renderer, `terminal-key-bar-${id}`).props.accessibilityLabel,
      );
    };
    expect(labels({})).toEqual(["Show keyboard", "Open message box"]);
    expect(labels({ keyboardUp: true, messageBoxOpen: true })).toEqual([
      "Hide keyboard",
      "Close message box",
    ]);
    const { renderer } = renderBar();
    expect(
      renderer.container.queryAll((node) => node.props.testID === "terminal-key-bar-enter"),
    ).toHaveLength(0);
  });

  it("disabled dims the keys and keeps the keyboard and message box buttons", () => {
    const { renderer } = renderBar({ disabled: true, enter: true });
    const disabled = (id: string) => byTestID(renderer, `terminal-key-bar-${id}`).props.disabled;
    expect(disabled("escape")).toBe(true);
    expect(disabled("enter")).toBe(true);
    expect(disabled("keyboard")).toBe(false);
    expect(disabled("message-box")).toBe(false);
  });

  it("repeats a held page key until it is released or the app leaves the foreground", () => {
    vi.useFakeTimers();
    const { renderer, onKey } = renderBar();
    const key = () => byTestID(renderer, "terminal-key-bar-page-up").props;
    act(() => key().onLongPress());
    act(() => vi.advanceTimersByTime(210));
    expect(onKey).toHaveBeenCalledTimes(4);
    act(() => key().onPressOut());
    act(() => vi.advanceTimersByTime(500));
    expect(onKey).toHaveBeenCalledTimes(4);

    act(() => key().onLongPress());
    act(() => {
      for (const handler of appStateHandlers) handler("background");
    });
    act(() => vi.advanceTimersByTime(500));
    expect(onKey).toHaveBeenCalledTimes(5);
  });
});

describe("TerminalArrowPad", () => {
  it("sits over its key and inside the page", () => {
    // 393 wide phone: centered over a key at 216, held back by the right margin for one at 257.
    expect(arrowPadLeft(216, 393)).toBe(94);
    expect(arrowPadLeft(257, 393)).toBe(129);
    expect(arrowPadLeft(30, 393)).toBe(20);
  });

  it("sends arrows without closing, repeats while held, and closes on a tap elsewhere", () => {
    vi.useFakeTimers();
    const onArrow = vi.fn();
    const onClose = vi.fn();
    const renderer = render(
      <TerminalArrowPad anchorX={216} bottom={88} onArrow={onArrow} onClose={onClose} />,
    );
    act(() =>
      byTestID(renderer, "terminal-arrow-pad").props.onLayout({
        nativeEvent: { layout: { width: 393 } },
      }),
    );
    press(renderer, "terminal-arrow-pad-up");
    press(renderer, "terminal-arrow-pad-right");
    expect(onArrow.mock.calls).toEqual([["up"], ["right"]]);

    act(() => byTestID(renderer, "terminal-arrow-pad-down").props.onLongPress());
    act(() => vi.advanceTimersByTime(140));
    act(() => byTestID(renderer, "terminal-arrow-pad-down").props.onPressOut());
    act(() => vi.advanceTimersByTime(500));
    expect(onArrow).toHaveBeenCalledTimes(5);
    expect(onClose).not.toHaveBeenCalled();

    press(renderer, "terminal-arrow-pad-dismiss");
    expect(onClose).toHaveBeenCalledOnce();
  });
});
