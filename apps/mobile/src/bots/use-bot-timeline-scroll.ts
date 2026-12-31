import { useRef, useState, type RefObject } from "react";
import type {
  FlatList,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from "react-native";

/**
 * Native MVCP config for inverted chat lists: keeps the reader's position locked while scrolled up when new messages
 * or streaming tokens arrive at index 0, and smoothly stays at y = 0 when already at the latest message.
 */
export const TIMELINE_MVCP = {
  minIndexForVisible: 0,
  autoscrollToTopThreshold: 10,
};
const BOTTOM_TOLERANCE = 2;
/** Visual bottom padding of the inverted list (`paddingTop` in flipped coordinates). */
const END_PADDING = 24;

export function useBotTimelineScroll<Item>(list: RefObject<FlatList<Item> | null>) {
  const following = useRef(true);
  const [atLatest, setAtLatest] = useState(true);
  const [topScrolled, setTopScrolled] = useState(false);
  const dragOffset = useRef<number | null>(null);
  const viewportHeight = useRef(0);

  function follow(next: boolean) {
    if (next === following.current) return;
    following.current = next;
    setAtLatest(next);
  }

  function onUserScrollBegin(event: NativeSyntheticEvent<NativeScrollEvent>) {
    dragOffset.current = event.nativeEvent.contentOffset.y;
  }

  function onUserMomentumBegin(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { y } = event.nativeEvent.contentOffset;
    dragOffset.current = y;
    // A fast upward flick can cross the bottom tolerance between drag end and momentum begin.
    if (following.current && y > BOTTOM_TOLERANCE) follow(false);
  }

  function onUserScrollEnd(event?: NativeSyntheticEvent<NativeScrollEvent>) {
    dragOffset.current = null;
    const y = event?.nativeEvent.contentOffset.y;
    if (!following.current && y !== undefined && y <= BOTTOM_TOLERANCE) follow(true);
  }

  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    // In an inverted list, visual top sits at `contentSize.height - layoutMeasurement.height`.
    setTopScrolled(contentSize.height - layoutMeasurement.height - contentOffset.y > 1);
    const previous = dragOffset.current;
    // Programmatic scrolls, layout changes, and nested horizontal scrollers do not alter vertical following.
    if (previous === null) return;
    dragOffset.current = contentOffset.y;
    // In an inverted list, y = 0 is the visual bottom (latest) and scrolling up increases y.
    if (contentOffset.y > previous && contentOffset.y > BOTTOM_TOLERANCE) follow(false);
    else if (contentOffset.y < previous && contentOffset.y <= BOTTOM_TOLERANCE) follow(true);
  }

  function onLayout(event: LayoutChangeEvent) {
    viewportHeight.current = event.nativeEvent.layout.height;
  }

  function jumpToLatest() {
    dragOffset.current = null;
    follow(true);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }

  /** To something in the visual bottom footer (`ListHeaderComponent`), whose top is `fromEnd` above the footer's end. */
  function scrollToFooter(fromEnd: number, barInset: number) {
    follow(false);
    const offset = END_PADDING + fromEnd + barInset + 16 - viewportHeight.current;
    list.current?.scrollToOffset({ offset: Math.max(0, offset), animated: true });
  }

  return {
    atLatest,
    topScrolled,
    maintainVisibleContentPosition: TIMELINE_MVCP,
    onScroll,
    onUserScrollBegin,
    onUserMomentumBegin,
    onUserScrollEnd,
    onLayout,
    jumpToLatest,
    scrollToFooter,
  };
}
