import { useRef, useState, type RefObject } from "react";
import type {
  FlatList,
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from "react-native";

/**
 * While the reader is scrolled up. The row at index 0 grows at its visual bottom as a reply streams, which does not move
 * its origin, so the row before it is the one to hold in place.
 * At the end nothing is held: the inverted list stays at y = 0, which is the newest row. Holding a row there and then
 * gliding to the end, as `autoscrollToTopThreshold` does, stops for good when a second row comes in meanwhile.
 */
const READING_MVCP = { minIndexForVisible: 1 };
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
    maintainVisibleContentPosition: atLatest ? undefined : READING_MVCP,
    onScroll,
    onUserScrollBegin,
    onUserMomentumBegin,
    onUserScrollEnd,
    onLayout,
    jumpToLatest,
    scrollToFooter,
    scrollToRow,
    onScrollToIndexFailed,
  };
}
