import type { ReactNode } from "react";
import { ScrollView, StyleSheet } from "react-native";

import { useMobilePlatform } from "../platform/theme/themeState.ts";

/**
 * Goes around an `inverted` list under a native bar. iOS softens what goes under the bar at the top of the first scroll
 * view of the page (decision 0126). An inverted list is flipped, with its top at the message field, so iOS blurred it
 * from there. This scroll view stands upright for the bar, and never scrolls.
 */
export function InvertedListFrame({ children }: { readonly children: ReactNode }) {
  const ios = useMobilePlatform() === "ios";
  if (!ios) return children;
  return (
    <ScrollView
      // React Native warns about a list inside a scroll view of the same direction.
      horizontal
      scrollEnabled={false}
      // A tap on the status bar is for the list: iOS ignores it while two scroll views take it.
      scrollsToTop={false}
      contentInsetAdjustmentBehavior="never"
      // The list decides what a touch does to the keyboard. This one takes a drag for a tap, and would close it.
      keyboardShouldPersistTaps="always"
      contentContainerStyle={styles.fill}
    >
      {children}
    </ScrollView>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
