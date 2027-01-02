import { useRef, useState, type RefObject } from "react";
import type { FlatList, NativeScrollEvent, NativeSyntheticEvent } from "react-native";
import { useReducedMotion } from "react-native-reanimated";

/**
 * At the newest row. The row before it is held where it is when something is added or the newest grows by a line, and then
 * the system scrolls to the end, so what is above slides up (decision 0279). A second row may come while it still slides,
 * and then the list is further from its end than any small distance: with one, the system stops there for good.
 */
const SLIDING_MVCP = { minIndexForVisible: 1, autoscrollToTopThreshold: 100_000 };
/**
 * While the reader is scrolled up. The row at index 0 grows at its visual bottom as a reply streams, which does not move
 * its origin, so the row before it is the one to hold in place.
 */
const READING_MVCP = { minIndexForVisible: 1 };
const BOTTOM_TOLERANCE = 2;

export function useBotTimelineScroll<Item>(list: RefObject<FlatList<Item> | null>) {
  const still = useReducedMotion();
  const following = useRef(true);
  const [atLatest, setAtLatest] = useState(true);
  const [topScrolled, setTopScrolled] = useState(false);
  const dragOffset = useRef<number | null>(null);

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

  function jumpToLatest() {
    dragOffset.current = null;
    follow(true);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }

  /** To the row at `index` of the list, which counts from the newest one. */
  function scrollToRow(index: number) {
    dragOffset.current = null;
    follow(false);
    list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
  }

  /** Rows that were never drawn have no height yet: go near, and try again once they are there. */
  function onScrollToIndexFailed({
    index,
    averageItemLength,
  }: {
    readonly index: number;
    readonly averageItemLength: number;
  }) {
    list.current?.scrollToOffset({ offset: averageItemLength * index, animated: false });
    setTimeout(() => {
      if (!following.current)
        list.current?.scrollToIndex({ index, viewPosition: 0.5, animated: false });
    }, 100);
  }

  return {
    atLatest,
    topScrolled,
    // With reduced motion the end stays the end, and what is above is at its new place at once.
    maintainVisibleContentPosition: !atLatest ? READING_MVCP : still ? undefined : SLIDING_MVCP,
    onScroll,
    onUserScrollBegin,
    onUserMomentumBegin,
    onUserScrollEnd,
    jumpToLatest,
    scrollToRow,
    onScrollToIndexFailed,
  };
}
