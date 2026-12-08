// Wiring layer for `react-native-pager-view`: tap -> setPage (pager animates), swipe -> onPageSelected
// writes back value, and the indicator bar reads the fractional tab position fed by onPageScroll. `pagerIndex` tracks
// where the pager itself rests so both directions reconcile against it before issuing commands, avoiding feedback loops.
import { useEffect, useRef, type RefObject } from "react";
import type PagerView from "react-native-pager-view";
import type {
  PagerViewOnPageScrollEventData,
  PagerViewOnPageSelectedEvent,
  PagerViewProps,
} from "react-native-pager-view";
import { useEvent, useSharedValue, type SharedValue } from "react-native-reanimated";

export interface SwipeTabsPagerBinding {
  /** Fractional tab position (`page + offset`): fed every frame by the pager. */
  readonly position: SharedValue<number>;
  readonly selectedIndex: number;
  readonly onPageScroll: PagerViewProps["onPageScroll"];
  readonly onPageSelected: (event: PagerViewOnPageSelectedEvent) => void;
}

/**
 * @param values Page values in render order; selected page is derived on the fly via `values.indexOf(value)`, storing values rather than indices.
 * @param pagerRef Ref attached to `PagerView`; held by the caller (returning a ref from a hook triggers React Compiler ref-value checks).
 */
export function useSwipeTabsPager<Value extends string>(
  values: readonly Value[],
  value: Value,
  onChange: (next: Value) => void,
  pagerRef: RefObject<PagerView | null>,
): SwipeTabsPagerBinding {
  const selectedIndex = Math.max(0, values.indexOf(value));
  const pagerIndex = useRef(selectedIndex);
  const position = useSharedValue(selectedIndex);

  const onPageScroll = useEvent<PagerViewOnPageScrollEventData>(
    (event) => {
      "worklet";
      if (!event.eventName.endsWith("onPageScroll")) return;
      position.set(event.position + event.offset);
    },
    ["onPageScroll"],
  );

  // External value changed -> move pager there; skip issuing a command when the swipe itself caused the change.
  // Jumps > 1 snap without animation: the mount window only covers +-1, so animating across pages would sweep past unmounted shells.
  useEffect(() => {
    if (pagerIndex.current === selectedIndex) return;
    const distance = Math.abs(selectedIndex - pagerIndex.current);
    pagerIndex.current = selectedIndex;
    if (distance > 1) {
      pagerRef.current?.setPageWithoutAnimation(selectedIndex);
    } else {
      pagerRef.current?.setPage(selectedIndex);
    }
  }, [pagerRef, selectedIndex]);

  const onPageSelected = (event: PagerViewOnPageSelectedEvent) => {
    const index = event.nativeEvent.position;
    pagerIndex.current = index;
    const selected = values[index];
    if (selected !== undefined && selected !== value) onChange(selected);
  };

  return {
    position,
    selectedIndex,
    // Reanimated's useEvent passes a flat payload to the UI thread (without a nativeEvent wrapper),
    // which does not match pager-view's DirectEventHandler signature; field names after crossing remain governed by pager-view types.
    onPageScroll: onPageScroll as unknown as PagerViewProps["onPageScroll"],
    onPageSelected,
  };
}
