import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import type { SplitLayout } from "./split-layout.ts";

// Split shell (IPadSplit): Inbox / Spaces in the left pane, terminal detail in the right pane. Each pane hosts its own
// single-item native stack with a pinned bar (`PageStack`, SIGO-663), built by the shell in `sigo.tsx`.
// Narrow windows show only one pane, matching phone page switching.
// Both panes stay at the same tree positions across both layouts so breakpoint transitions do not remount:
// selected terminal, draft, and take-control state remain in the original components.

export function SplitShell({
  layout,
  showSidebar,
  sidebar,
  detail,
}: {
  layout: SplitLayout;
  /** On narrow windows, show the left pane (home) instead of the right pane (terminal); in split layout both are shown. */
  showSidebar: boolean;
  sidebar: ReactNode;
  detail: ReactNode;
}) {
  const colors = useThemeColors();
  return (
    <View style={styles.row}>
      <View
        testID="split-sidebar"
        style={
          layout.split
            ? [
                styles.sidebar,
                {
                  width: layout.sidebarWidth,
                  backgroundColor: colors.surfaceSidebar ?? colors.surfaceCanvas,
                  borderRightColor: colors.line,
                },
              ]
            : showSidebar
              ? styles.fill
              : styles.hidden
        }
      >
        {sidebar}
      </View>
      <View
        testID="split-detail"
        style={layout.split || !showSidebar ? styles.fill : styles.hidden}
      >
        {detail}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: "row" },
  fill: { flex: 1 },
  hidden: { display: "none" },
  sidebar: { borderRightWidth: StyleSheet.hairlineWidth },
});
