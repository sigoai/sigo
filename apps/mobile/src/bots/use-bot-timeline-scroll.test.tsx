import { act, createRef } from "react";
import type {
  FlatList,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from "react-native";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { useBotTimelineScroll } from "./use-bot-timeline-scroll.ts";

function scrollEvent(
  y: number,
  contentHeight = 2000,
  viewportHeight = 700,
): NativeSyntheticEvent<NativeScrollEvent> {
  return {
    nativeEvent: {
      contentOffset: { x: 0, y },
      contentSize: { width: 390, height: contentHeight },
      layoutMeasurement: { width: 390, height: viewportHeight },
    },
  } as NativeSyntheticEvent<NativeScrollEvent>;
}

function layoutEvent(height: number): LayoutChangeEvent {
  return {
    nativeEvent: { layout: { x: 0, y: 0, width: 390, height } },
  } as LayoutChangeEvent;
}

function mountHook() {
  const scrollToOffset = vi.fn();
  const list = createRef<FlatList<string>>();
  list.current = { scrollToOffset } as unknown as FlatList<string>;
  let current: ReturnType<typeof useBotTimelineScroll<string>> | undefined;
  function Probe() {
    current = useBotTimelineScroll(list);
    return null;
  }
  const root = createRoot();
  act(() => root.render(<Probe />));
  return {
    scrollToOffset,
    get state() {
      if (!current) throw new Error("Hook did not mount");
      return current;
    },
    unmount: () => act(() => root.unmount()),
  };
}

describe("useBotTimelineScroll", () => {
  it("tracks inverted top-edge scroll state for the Android app bar", () => {
    const hook = mountHook();
    expect(hook.state.topScrolled).toBe(false);

    // At the bottom of an overflowing inverted list (y = 0), older messages sit behind the visual top bar.
    act(() => hook.state.onScroll(scrollEvent(0, 2000, 700)));
    expect(hook.state.topScrolled).toBe(true);

    // Reaching the visual top (y = contentHeight - viewportHeight) clears the elevated top bar.
    act(() => hook.state.onScroll(scrollEvent(1300, 2000, 700)));
    expect(hook.state.topScrolled).toBe(false);

    // Short conversations that fit inside the viewport never elevate the top bar.
    act(() => hook.state.onScroll(scrollEvent(0, 700, 700)));
    expect(hook.state.topScrolled).toBe(false);
    hook.unmount();
  });

  it("scrolls to a footer card using inverted coordinates independent of total virtualized content height", () => {
    const hook = mountHook();
    act(() => hook.state.onLayout(layoutEvent(700)));

    // Card top is 900px above the visual bottom of the footer, under a 96px iOS bar:
    // target offset = END_PADDING (24) + 900 + 96 + 16 - 700 = 336.
    act(() => hook.state.scrollToFooter(900, 96));
    expect(hook.state.atLatest).toBe(false);
    expect(hook.scrollToOffset).toHaveBeenCalledWith({ offset: 336, animated: true });

    // A card already within the first viewport clamps to offset 0.
    hook.scrollToOffset.mockClear();
    act(() => hook.state.scrollToFooter(380, 96));
    expect(hook.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: true });
    hook.unmount();
  });

  it("holds the row before the newest while the reader is scrolled up, so a growing reply does not move the text", () => {
    const hook = mountHook();
    act(() => {
      hook.state.onUserScrollBegin(scrollEvent(0));
      hook.state.onScroll(scrollEvent(120));
      hook.state.onUserScrollEnd(scrollEvent(120));
    });
    // No threshold either: nothing pulls the reader back to the end.
    expect(hook.state.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 1 });

    act(() => hook.state.jumpToLatest());
    expect(hook.state.maintainVisibleContentPosition).toBeUndefined();
    hook.unmount();
  });

  it("holds no row at the end, where a second row would stop the native scroll to the newest one", () => {
    const hook = mountHook();
    expect(hook.state.maintainVisibleContentPosition).toBeUndefined();
    hook.unmount();
  });

  it("snaps to offset 0 on jumpToLatest and ignores programmatic scroll events", () => {
    const hook = mountHook();
    act(() => {
      hook.state.onUserScrollBegin(scrollEvent(0));
      hook.state.onScroll(scrollEvent(120));
      hook.state.onUserScrollEnd(scrollEvent(120));
    });
    expect(hook.state.atLatest).toBe(false);

    // Programmatic scroll to 0 without an active user gesture does not resume following on its own.
    act(() => hook.state.onScroll(scrollEvent(0)));
    expect(hook.state.atLatest).toBe(false);

    act(() => hook.state.jumpToLatest());
    expect(hook.state.atLatest).toBe(true);
    expect(hook.scrollToOffset).toHaveBeenCalledWith({ offset: 0, animated: false });
    hook.unmount();
  });
});
