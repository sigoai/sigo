import { StyleSheet, Text, View } from "react-native";

import type { PageHeader } from "../page-header/page-header.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { EmptyState, Icon, Menu } from "../ui/index.ts";

// Terminal pinned native bar (IOSTerminal / IPadSplit / IOSChat, design decision 0125): the system back button, the
// More bar item, and the bar itself are native; only the title view (real terminal title, working directory · computer
// subtitle) is drawn by JS. For an agent terminal with Chat, the title is the view switch (decision 0095): the subtitle
// starts with the current view and a chevron, and tapping it opens a Terminal / Chat menu. Pane indicators are omitted.

export type TerminalView = "terminal" | "chat";

const VIEW_LABEL: Record<TerminalView, string> = { terminal: "Terminal", chat: "Chat" };
const VIEW_OPTIONS = [
  { value: "terminal", label: "Terminal", testID: "terminal-view-terminal" },
  { value: "chat", label: "Chat", testID: "terminal-view-chat" },
] as const;

interface TerminalViewSwitch {
  readonly current: TerminalView;
  readonly onSelect: (view: TerminalView) => void;
}

/** Title + place subtitle; for a terminal with Chat it is the Terminal / Chat view switch (decision 0095). */
function TerminalHeaderTitle({
  title,
  subtitle,
  view,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly view?: TerminalViewSwitch | undefined;
}) {
  const colors = useThemeColors();
  const titles = (
    <View style={styles.titles}>
      <Text
        accessibilityRole="header"
        numberOfLines={1}
        className="text-title font-semibold text-fg"
      >
        {title}
      </Text>
      <View style={styles.subtitle}>
        <Text numberOfLines={1} className="shrink text-caption text-fg-subtle">
          {view && (
            <Text className="font-semibold text-fg-muted">{VIEW_LABEL[view.current]} · </Text>
          )}
          {subtitle}
        </Text>
        {view && <Icon name="chevron-down" size={10} color={colors.fgSubtle} />}
      </View>
    </View>
  );
  if (!view) return titles;
  return (
    <View style={styles.menu}>
      <Menu
        title="View"
        options={VIEW_OPTIONS}
        value={view.current}
        onSelect={view.onSelect}
        testID="terminal-view-menu"
        accessibilityLabel={`${title}, ${VIEW_LABEL[view.current]} view. Switch view`}
      >
        {titles}
      </Menu>
    </View>
  );
}

/**
 * Terminal native bar (IOSTerminal): standard title, system back button, title + place subtitle (and view switch) as
 * the title view, content laid out below the bar so the PTY grid is measured once. Declared by the shell for the first
 * frame on the phone stack and in the iPad detail column, and refined by the terminal screens (observer adds `More`).
 */
export function terminalPageHeader({
  title,
  subtitle,
  view,
  hidden = false,
  right,
}: {
  readonly title: string;
  readonly subtitle: string;
  readonly view?: TerminalViewSwitch | undefined;
  /** Landscape with the keyboard up: the bar hides so the terminal keeps its rows. */
  readonly hidden?: boolean;
  readonly right?: PageHeader["right"];
}): PageHeader {
  return {
    title,
    contentBehindBar: false,
    titleView: (
      <View style={styles.barTitle}>
        <TerminalHeaderTitle title={title} subtitle={subtitle} view={view} />
      </View>
    ),
    ...(hidden && { hidden: true }),
    ...(right !== undefined && right.length > 0 && { right }),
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
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  subtitle: { flexDirection: "row", alignItems: "center", gap: 3, maxWidth: "100%" },
  menu: { flex: 1, minWidth: 0 },
  // Native title views size to their content; cap the width so long titles truncate between the bar items.
  barTitle: { maxWidth: 240 },
  empty: { flex: 1, justifyContent: "center", padding: 24 },
});
