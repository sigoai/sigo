import { useState } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

/**
 * Scroll props for a page's main ScrollView under a pinned native bar, plus whether it is scrolled past its top edge
 * for `PageHeader.scrolled` (Android elevated top app bar). Spread `scrollProps` onto the ScrollView: the automatic
 * content inset lets the system insets cover the bar, status bar, and tab bar and drive the iOS large-title collapse;
 * iOS ignores `scrolled`, since the system draws the scroll edge effect.
 */
export function usePageScrolled() {
  const [scrolled, setScrolled] = useState(false);
  return {
    scrolled,
    scrollProps: {
      contentInsetAdjustmentBehavior: "automatic" as const,
      scrollEventThrottle: 16,
      onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) =>
        setScrolled(event.nativeEvent.contentOffset.y > 0),
    },
  };
}
