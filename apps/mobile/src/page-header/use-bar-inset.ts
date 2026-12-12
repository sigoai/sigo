import { useState } from "react";
import type { NativeSyntheticEvent } from "react-native";
import type { HeaderHeightChangeEventType } from "react-native-screens";

import { useMobilePlatform } from "../platform/theme/themeState.ts";
import type { PageHeader } from "./page-header.ts";

/**
 * Bar geometry a stack host shares with its page (`PageStack`, `MobileScreenStack` detail items): wire
 * `onHeaderHeightChange` to the `ScreenStackItem`. `barInset` is the height content scrolls under (iOS content
 * behind the translucent bar), which pages add to scroll-to-row targets; 0 when content sits below the bar.
 */
export function useBarInset(header: PageHeader | undefined) {
  const platform = useMobilePlatform();
  const [barHeight, setBarHeight] = useState(0);
  const barVisible = header !== undefined && header.hidden !== true;
  const contentBehindBar = header?.contentBehindBar ?? true;
  return {
    barHeight,
    barVisible,
    contentBehindBar,
    barInset: platform === "ios" && barVisible && contentBehindBar ? barHeight : 0,
    onHeaderHeightChange: (event: NativeSyntheticEvent<HeaderHeightChangeEventType>) =>
      setBarHeight(event.nativeEvent.headerHeight),
  };
}
