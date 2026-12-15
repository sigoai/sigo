import { StyleSheet, Text, View } from "react-native";

import type { PageHeader, PageHeaderButton } from "../page-header/page-header.ts";
import { EmptyState } from "../ui/index.ts";

/** Shared native bar for Terminal and Chat, on the phone stack and iPad detail column. */
export function terminalPageHeader({
  title,
  subtitle,
  hidden = false,
  right,
}: {
  readonly title: string;
  readonly subtitle: string;
  /** Landscape with the keyboard up: the bar hides so the terminal keeps its rows. */
  readonly hidden?: boolean;
  readonly right?: PageHeader["right"];
}): PageHeader {
  return {
    title,
    backTitleVisible: false,
    contentBehindBar: false,
    titleView: (
      <View style={styles.titles}>
        <Text
          accessibilityRole="header"
          numberOfLines={1}
          className="text-title font-semibold text-fg"
        >
          {title}
        </Text>
        <Text numberOfLines={1} className="text-caption text-fg-subtle">
          {subtitle}
        </Text>
      </View>
    ),
    ...(hidden && { hidden: true }),
    ...(right !== undefined && right.length > 0 && { right }),
  };
}

/** Same trailing item in both views (decision 0139). */
export function terminalMoreItem(open: () => void, testID: string): PageHeaderButton {
  return {
    kind: "button",
    icon: "ellipsis-horizontal",
    accessibilityLabel: "More",
    testID: `${testID}-button`,
    onPress: open,
  };
}

/** No terminal selected yet in the split right pane. */
export function NoTerminalSelected() {
  return (
    <View style={styles.empty}>
      <EmptyState
        icon="terminal-outline"
        title="Select a terminal"
        text="Open a terminal from Inbox or Spaces on the left to view and type here."
        testID="split-detail-empty"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  titles: {
    maxWidth: 250,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  empty: { flex: 1, justifyContent: "center", padding: 24 },
});
