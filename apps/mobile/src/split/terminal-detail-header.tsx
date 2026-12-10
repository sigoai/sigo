import type { ReactNode } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { EmptyState, GlassIconButton, IconButton, supportsLiquidGlass } from "../ui/index.ts";

// Terminal detail header (IOSTerminal / IPadSplit): back to Inbox, real terminal title, working directory · computer subtitle,
// More menu, and "another device recently typed" notice. Pane indicators and view switching depend on SIGO-201 / ADR-0012 and are omitted here.
// Phone header is centered; iPad right pane is left-aligned with no back button (left sidebar remains visible).

// oxlint-disable-next-line sigo/derive-from-schema -- Viewport layout mode is a split-breakpoint concept, unrelated to Access DeviceKind.
export type TerminalDetailLayout = "phone" | "tablet";

export interface TerminalDetailHeaderProps {
  readonly layout: TerminalDetailLayout;
  readonly title: string;
  readonly subtitle: string;
  readonly onBack?: (() => void) | undefined;
  /** Trailing actions like "More" on the right; reserves equal width when omitted to keep the title centered. */
  readonly trailing?: ReactNode;
  /** Notice below the header (another device recently typed). */
  readonly notice?: ReactNode;
}

/** Back to Inbox: system Liquid Glass circle on iOS 26+, solid circular arrow on older iOS and Android. */
function BackToInbox({ onPress }: { readonly onPress: () => void }) {
  if (supportsLiquidGlass(Platform))
    return (
      <GlassIconButton
        name="arrow-back"
        accessibilityLabel="Back to Inbox"
        onPress={onPress}
        testID="terminal-back-inbox"
      />
    );
  return (
    <IconButton
      name="arrow-back"
      tone="strong"
      size={36}
      accessibilityLabel="Back to Inbox"
      onPress={onPress}
      testID="terminal-back-inbox"
    />
  );
}

export function TerminalDetailHeader({
  layout,
  title,
  subtitle,
  onBack,
  trailing,
  notice,
}: TerminalDetailHeaderProps) {
  const colors = useThemeColors();
  const phone = layout === "phone";
  return (
    <View style={{ backgroundColor: colors.surfaceTerminal }} testID="terminal-detail-header">
      <View style={phone ? styles.phoneRow : styles.tabletRow}>
        {phone ? onBack && <BackToInbox onPress={onBack} /> : null}
        <View style={phone ? styles.centeredTitles : styles.startTitles}>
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
  centeredTitles: { flex: 1, minWidth: 0, alignItems: "center" },
  startTitles: { flex: 1, minWidth: 0, alignItems: "flex-start" },
  trailing: { minWidth: 44, alignItems: "flex-end" },
  centeredNotice: { alignItems: "center", paddingBottom: 8, paddingHorizontal: 16 },
  startNotice: { alignItems: "flex-start", paddingHorizontal: 20, paddingBottom: 8 },
  empty: { flex: 1, justifyContent: "center", padding: 24 },
});
