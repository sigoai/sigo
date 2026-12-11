import { useState } from "react";
import type { NativeScrollEvent, NativeSyntheticEvent } from "react-native";

/**
 * Tracks whether a page's main ScrollView is scrolled past its top edge, for `PageHeader.scrolled`
 * (Android elevated top app bar). iOS ignores it: the system drives large-title collapse and the scroll edge effect.
 * Spread `scrollProps` onto the ScrollView.
 */
export function usePageScrolled() {
  const [scrolled, setScrolled] = useState(false);
  return {
    scrolled,
    scrollProps: {
      scrollEventThrottle: 16,
      onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) =>
        setScrolled(event.nativeEvent.contentOffset.y > 0),
    },
  };
}
