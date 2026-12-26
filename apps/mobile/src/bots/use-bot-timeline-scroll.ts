import { useEffect, useRef, useState, type RefObject } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

import type { FlashListRef } from "../ui/infra/flash-list/FlashList.ts";

const FOLLOW_LATEST = {
  startRenderingFromBottom: true,
  autoscrollToBottomThreshold: 0.05,
  animateAutoScrollToBottom: false,
};
const KEEP_READING_POSITION = { startRenderingFromBottom: true };
const BOTTOM_TOLERANCE = 2;
/** `pb-6` of the list. */
const END_PADDING = 24;

export function useBotTimelineScroll<Item>(list: RefObject<FlashListRef<Item> | null>) {
  const following = useRef(true);
  const [atLatest, setAtLatest] = useState(true);
  const dragOffset = useRef<number | null>(null);
  const scrollFrame = useRef<number | undefined>(undefined);
  const contentHeight = useRef(0);

  useEffect(
    () => () => {
      if (scrollFrame.current !== undefined) cancelAnimationFrame(scrollFrame.current);
    },
    [],
  );

  function follow(next: boolean) {
    if (next === following.current) return;
    following.current = next;
    setAtLatest(next);
  }

  function onUserScrollBegin(event: NativeSyntheticEvent<NativeScrollEvent>) {
    dragOffset.current = event.nativeEvent.contentOffset.y;
  }

  function onUserScrollEnd() {
    dragOffset.current = null;
  }

  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const distance = contentSize.height - layoutMeasurement.height - contentOffset.y;
    const previous = dragOffset.current;
    // Layout changes and nested horizontal scrollers do not resume vertical following.
    if (previous === null) return;
    dragOffset.current = contentOffset.y;
    if (contentOffset.y < previous && distance > BOTTOM_TOLERANCE) follow(false);
    else if (contentOffset.y > previous && distance <= BOTTOM_TOLERANCE) follow(true);
  }

  function onContentSizeChange(_width: number, height: number) {
    contentHeight.current = height;
    // The Live reply can grow without a FlashList data change.
    if (!following.current || scrollFrame.current !== undefined) return;
    scrollFrame.current = requestAnimationFrame(() => {
      scrollFrame.current = undefined;
      if (following.current)
        list.current?.scrollToOffset({ offset: contentHeight.current, animated: false });
    });
  }

  function jumpToLatest() {
    follow(true);
    list.current?.scrollToEnd({ animated: false });
  }

  function scrollToItem(index: number, barInset: number) {
    follow(false);
    // FlashList adds viewOffset to the target scroll offset. Leave 16pt below the pinned bar.
    void list.current?.scrollToIndex({ index, animated: true, viewOffset: -(barInset + 16) });
  }

  /** To something in the footer, whose top is `fromEnd` above the end of the footer. */
  function scrollToFooter(fromEnd: number, barInset: number) {
    follow(false);
    const offset = contentHeight.current - END_PADDING - fromEnd - barInset - 16;
    list.current?.scrollToOffset({ offset: Math.max(0, offset), animated: true });
  }

  return {
    atLatest,
    maintainVisibleContentPosition: atLatest ? FOLLOW_LATEST : KEEP_READING_POSITION,
    onScroll,
    onUserScrollBegin,
    onUserScrollEnd,
    onContentSizeChange,
    jumpToLatest,
    scrollToFooter,
    scrollToItem,
  };
}
