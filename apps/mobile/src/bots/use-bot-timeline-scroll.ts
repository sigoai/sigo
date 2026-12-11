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

  function onScrollBeginDrag(event: NativeSyntheticEvent<NativeScrollEvent>) {
    dragOffset.current = event.nativeEvent.contentOffset.y;
  }

  function onScrollEndDrag() {
    dragOffset.current = null;
  }

  function onScroll(event: NativeSyntheticEvent<NativeScrollEvent>) {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const distance = contentSize.height - layoutMeasurement.height - contentOffset.y;
    const previous = dragOffset.current;
    if (previous !== null) dragOffset.current = contentOffset.y;
    if (previous !== null && contentOffset.y < previous && distance > BOTTOM_TOLERANCE) {
      follow(false);
    } else if (distance <= BOTTOM_TOLERANCE && (previous === null || contentOffset.y > previous)) {
      follow(true);
    }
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

  function scrollToItem(index: number) {
    follow(false);
    void list.current?.scrollToIndex({ index, animated: true, viewOffset: 16 });
  }

  return {
    atLatest,
    maintainVisibleContentPosition: atLatest ? FOLLOW_LATEST : KEEP_READING_POSITION,
    onScroll,
    onScrollBeginDrag,
    onScrollEndDrag,
    onContentSizeChange,
    jumpToLatest,
    scrollToItem,
  };
}
