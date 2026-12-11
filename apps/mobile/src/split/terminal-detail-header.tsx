import type { ReactNode } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import type { PageHeader } from "../page-header/page-header.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  EmptyState,
  GlassIconButton,
  Icon,
  IconButton,
  Menu,
  supportsLiquidGlass,
} from "../ui/index.ts";

// Terminal detail header (IOSTerminal / IPadSplit / IOSChat): back button popping the nav stack, real terminal title, working directory · computer subtitle,
// More menu, and "another device recently typed" notice. For an agent terminal with Chat, the title is the view switch (decision 0095):
// the subtitle starts with the current view and a chevron, and tapping it opens a Terminal / Chat menu. Pane indicators are omitted.
// Phone header is centered; iPad right pane is left-aligned with no back button (left sidebar remains visible).
// Phone (SIGO-661, design decision 0125): the bar is native; `terminalPageHeader` describes it and only the title view
// (`TerminalHeaderTitle`) is drawn by JS. `TerminalDetailHeader` remains for the iPad right pane (SIGO-663).

// oxlint-disable-next-line sigo/derive-from-schema -- Viewport layout mode is a split-breakpoint concept, unrelated to Access DeviceKind.
export type TerminalDetailLayout = "phone" | "tablet";

export type TerminalView = "terminal" | "chat";

const VIEW_LABEL: Record<TerminalView, string> = { terminal: "Terminal", chat: "Chat" };
const VIEW_OPTIONS = [
  { value: "terminal", label: "Terminal", testID: "terminal-view-terminal" },
  { value: "chat", label: "Chat", testID: "terminal-view-chat" },
] as const;

export interface TerminalDetailHeaderProps {
  readonly layout: TerminalDetailLayout;
  readonly title: string;
  readonly subtitle: string;
  readonly onBack?: (() => void) | undefined;
  /** Accessible label for the back button; defaults to "Back". */
  readonly backLabel?: string | undefined;
  /** Trailing actions like "More" on the right; reserves equal width when omitted to keep the title centered. */
  readonly trailing?: ReactNode;
  /** Notice below the header (another device recently typed). */
  readonly notice?: ReactNode;
  /** The view switch, for a terminal that also has a Chat view; omitted, the title is plain. */
  readonly view?:
    | { readonly current: TerminalView; readonly onSelect: (view: TerminalView) => void }
    | undefined;
}

/** Stack back button: system Liquid Glass circle on iOS 26+, solid circular arrow on older iOS and Android. */
function BackButton({
  onPress,
  label = "Back",
}: {
  readonly onPress: () => void;
  readonly label?: string | undefined;
}) {
  if (supportsLiquidGlass(Platform))
    return (
      <GlassIconButton
        name="arrow-back"
        accessibilityLabel={label}
        onPress={onPress}
        testID="terminal-back-inbox"
      />
    );
  return (
    <IconButton
      name="arrow-back"
      tone="strong"
      size={36}
      accessibilityLabel={label}
      onPress={onPress}
      testID="terminal-back-inbox"
    />
  );
}

type TerminalViewSwitch = NonNullable<TerminalDetailHeaderProps["view"]>;

/** Title + place subtitle; for a terminal with Chat it is the Terminal / Chat view switch (decision 0095). */
export function TerminalHeaderTitle({
  layout,
  title,
  subtitle,
  view,
}: {
  readonly layout: TerminalDetailLayout;
  readonly title: string;
  readonly subtitle: string;
  readonly view?: TerminalViewSwitch | undefined;
}) {
  const colors = useThemeColors();
  const titles = (
    <View style={layout === "phone" ? styles.centeredTitles : styles.startTitles}>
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
 * Phone Terminal native bar (IOSTerminal): standard title, system back button, title + place subtitle (and view
 * switch) as the title view, content laid out below the bar so the PTY grid is measured once. Declared by the shell
 * for the first frame and refined by the terminal screens (observer adds `More`).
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
        <TerminalHeaderTitle layout="phone" title={title} subtitle={subtitle} view={view} />
      </View>
    ),
    ...(hidden && { hidden: true }),
    ...(right !== undefined && right.length > 0 && { right }),
  };
}

export function TerminalDetailHeader({
  layout,
  title,
  subtitle,
  onBack,
  backLabel,
  trailing,
  notice,
  view,
}: TerminalDetailHeaderProps) {
  const colors = useThemeColors();
  const phone = layout === "phone";
  return (
    <View style={{ backgroundColor: colors.surfaceTerminal }} testID="terminal-detail-header">
      <View style={phone ? styles.phoneRow : styles.tabletRow}>
        {phone ? onBack && <BackButton onPress={onBack} label={backLabel} /> : null}
        <TerminalHeaderTitle layout={layout} title={title} subtitle={subtitle} view={view} />
        <View style={phone ? styles.trailing : undefined}>{trailing}</View>
      </View>
      {notice !== undefined && (
        <View style={phone ? styles.centeredNotice : styles.startNotice}>{notice}</View>
      )}
    </View>
  );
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
  phoneRow: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
  },
  tabletRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 8,
  },
  centeredTitles: {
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
  startTitles: { flex: 1, minWidth: 0, alignItems: "flex-start" },
  trailing: { minWidth: 44, alignItems: "flex-end" },
  centeredNotice: { alignItems: "center", paddingBottom: 8, paddingHorizontal: 16 },
  startNotice: { alignItems: "flex-start", paddingHorizontal: 20, paddingBottom: 8 },
  empty: { flex: 1, justifyContent: "center", padding: 24 },
});
