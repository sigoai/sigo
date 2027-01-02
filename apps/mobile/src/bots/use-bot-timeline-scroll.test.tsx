import { act, createRef } from "react";
import type { FlatList, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { createRoot } from "test-renderer";
import { describe, expect, it, vi } from "vitest";

import { useBotTimelineScroll } from "./use-bot-timeline-scroll.ts";

const motion = vi.hoisted(() => ({ reduced: false }));
vi.mock("react-native-reanimated", () => ({ useReducedMotion: () => motion.reduced }));

/** The row before the newest is held, and the system then scrolls to the end. */
const SLIDES = { minIndexForVisible: 1, autoscrollToTopThreshold: 100_000 };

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
    expect(hook.state.maintainVisibleContentPosition).toEqual(SLIDES);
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

  it("is at the end at once with reduced motion", () => {
    motion.reduced = true;
    const hook = mountHook();
    expect(hook.state.maintainVisibleContentPosition).toBeUndefined();
    hook.unmount();
    motion.reduced = false;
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
    expect(hook.state.maintainVisibleContentPosition).toEqual(SLIDES);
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
