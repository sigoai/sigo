// Wiring layer for LineTabs indicator animation and scrollable auto-reveal. Only does two things:
// feeds onLayout measurements into lineTabsMath, and syncs the results to two external systems -- the UI-thread shared value and ScrollView.scrollTo.
//
// Indicator movement uses a single shared value: fractional tab position. Without a pager this hook drives it with withTiming;
// with a pager (SwipeTabs), onPageScroll feeds it every frame so the indicator tracks the swipe directly.
import { useEffect, useRef, useState, type RefObject } from "react";
import type {
  LayoutChangeEvent,
  NativeScrollEvent,
  NativeSyntheticEvent,
  ScrollViewInstance,
} from "react-native";
import {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

import { motionDurations } from "../../foundation/motionTokens.ts";
import {
  contentExtent,
  indicatorAtPosition,
  indicatorMetrics,
  orderedMetrics,
  sameOrderedMetrics,
  scrollOffsetToReveal,
  type LineTabMetrics,
} from "./lineTabsMath.ts";

const INDICATOR_TIMING = { duration: motionDurations.indicator };

/**
 * @param optionKeys Current option values in render order; used to ignore stale measurements from removed options.
 * @param scrollRef Ref attached to the ScrollView when `scrollable` is true, owned by the caller.
 * @param externalPosition Fractional tab position driven by an external pager; when provided, it takes over indicator offset.
 * @param contentInset Horizontal padding (pt) on each side of scroll content when scrollable.
 */
export function useLineTabsIndicator(
  optionKeys: readonly string[],
  value: string,
  scrollable: boolean,
  scrollRef: RefObject<ScrollViewInstance | null>,
  externalPosition?: SharedValue<number>,
  contentInset = 0,
) {
  const [layouts, setLayouts] = useState<Record<string, LineTabMetrics>>({});
  const [viewportWidth, setViewportWidth] = useState(0);
  const scrollOffset = useRef(0);
  const hasSettled = useRef(false);

  const ownPosition = useSharedValue(0);
  const position = externalPosition ?? ownPosition;
  const metricsList = useSharedValue<readonly (LineTabMetrics | null)[]>([]);
  const indicatorStyle = useAnimatedStyle(() => {
    const metrics = indicatorAtPosition(metricsList.value, position.value);
    if (metrics === null) return { opacity: 0, width: 0, transform: [{ translateX: 0 }] };
    return { opacity: 1, width: metrics.width, transform: [{ translateX: metrics.x }] };
  });

  const ordered = orderedMetrics(layouts, optionKeys);
  const published = useRef<readonly (LineTabMetrics | null)[]>([]);
  // Publish layout table to the UI thread. `ordered` is a fresh array each render, so compare by value first to avoid per-frame cross-thread writes.
  useEffect(() => {
    if (sameOrderedMetrics(published.current, ordered)) return;
    published.current = ordered;
    metricsList.set(ordered);
  }, [metricsList, ordered]);

  const selectedIndex = optionKeys.indexOf(value);
  useEffect(() => {
    if (externalPosition !== undefined) return;
    if (selectedIndex < 0) return;
    const instant = !hasSettled.current;
    hasSettled.current = true;
    position.set(instant ? selectedIndex : withTiming(selectedIndex, INDICATOR_TIMING));
  }, [externalPosition, position, selectedIndex]);

  const metrics = indicatorMetrics(layouts, value);
  const metricX = metrics?.x ?? null;
  const metricWidth = metrics?.width ?? null;
  const extent = contentExtent(layouts, optionKeys);

  useEffect(() => {
    if (!scrollable || metricX === null || metricWidth === null) return;
    const target = scrollOffsetToReveal(
      { x: metricX + contentInset, width: metricWidth },
      { viewportWidth, contentWidth: extent + 2 * contentInset, offset: scrollOffset.current },
    );
    if (target === null) return;
    scrollOffset.current = target;
    scrollRef.current?.scrollTo({ x: target, animated: true });
  }, [scrollable, metricX, metricWidth, viewportWidth, extent, contentInset, scrollRef]);

  const onTriggerLayout = (optionKey: string, event: LayoutChangeEvent) => {
    const { x, width } = event.nativeEvent.layout;
    setLayouts((previous) => {
      const measured = previous[optionKey];
      if (measured !== undefined && measured.x === x && measured.width === width) return previous;
      return { ...previous, [optionKey]: { x, width } };
    });
  };

  const onViewportLayout = (event: LayoutChangeEvent) =>
    setViewportWidth(event.nativeEvent.layout.width);

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffset.current = event.nativeEvent.contentOffset.x;
  };

  return { indicatorStyle, onScroll, onTriggerLayout, onViewportLayout };
}
