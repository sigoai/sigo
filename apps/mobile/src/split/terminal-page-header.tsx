import { useMemo } from "react";
import { PanResponder, Pressable, StyleSheet, Text, View } from "react-native";

import type { PageHeader } from "../page-header/page-header.ts";
import { EmptyState } from "../ui/index.ts";

export interface TerminalPaneDots {
  readonly dots: readonly {
    readonly id: string;
    readonly current: boolean;
    readonly attention: boolean;
  }[];
  readonly open: () => void;
  readonly swipe: (direction: number) => void;
}

/** Shared native bar for Terminal and Chat, on the phone stack and iPad detail column. */
export function terminalPageHeader({
  title,
  subtitle,
  hidden = false,
  right,
  panes,
}: {
  readonly title: string;
  readonly subtitle: string;
  /** Landscape with the keyboard up: the bar hides so the terminal keeps its rows. */
  readonly hidden?: boolean;
  readonly right?: PageHeader["right"];
  readonly panes?: TerminalPaneDots | undefined;
}): PageHeader {
  return {
    title,
    backTitleVisible: false,
    contentBehindBar: false,
    titleView: panes ? (
      <PaneTitle title={title} subtitle={subtitle} panes={panes} />
    ) : (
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

function PaneTitle({
  title,
  subtitle,
  panes,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly panes: TerminalPaneDots;
}) {
  const responder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponderCapture: (_, { dx, dy }) =>
          Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy),
        onPanResponderRelease: (_, { dx }) => {
          if (Math.abs(dx) > 30) panes.swipe(dx < 0 ? 1 : -1);
        },
      }),
    [panes],
  );
  return (
    <Pressable
      {...responder.panHandlers}
      style={styles.titles}
      accessibilityRole="button"
      accessibilityLabel={`${title}, ${subtitle}. Pane ${panes.dots.findIndex((dot) => dot.current) + 1} of ${panes.dots.length}. Show panes`}
      onPress={panes.open}
    >
      <Text numberOfLines={1} className="text-title font-semibold text-fg">
        {title}
      </Text>
      <Text numberOfLines={1} className="text-caption text-fg-subtle">
        {subtitle}
      </Text>
      <View className="flex-row gap-1 pt-0.5" accessible={false}>
        {panes.dots.map(({ id, current, attention }) => (
          <View
            key={id}
            style={styles.dot}
            className={current ? "bg-fg" : attention ? "bg-status-attention" : "bg-fill-key-active"}
          />
        ))}
      </View>
    </Pressable>
  );
}

/** No terminal selected yet in the split right pane. */
export function NoTerminalSelected() {
  return (
    <View style={styles.empty}>
      <EmptyState
        icon="terminal-outline"
        title="Select a terminal"
        text="Open a terminal from Inbox or Computers on the left to view and type here."
        testID="split-detail-empty"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  dot: { width: 5, height: 5, borderRadius: 999 },
  titles: {
    maxWidth: 250,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  empty: { flex: 1, justifyContent: "center", padding: 24 },
});
