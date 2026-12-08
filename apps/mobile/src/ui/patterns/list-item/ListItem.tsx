// List row skeleton with leading block: iOS follows the IOSInbox board (leading offset down by 12, hairline bottom border on body),
// Android follows the AndroidInbox board (Material 3 three-line list item, min height 72, 16px gap, no divider).
// Handles only layout, dividers, and offline dimming; content comes from callers and platform differences come from useMobilePlatform().
import type { ReactNode } from "react";
import { Pressable, StyleSheet, View, type PressableProps } from "react-native";

import { androidMetrics } from "../../../platform/theme/shape.generated.ts";
import { useMobilePlatform, type MobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";

/** Sub-row indentation: `nested` aligns helper sub-rows and `footer` aligns collapsed footer rows with the leading block. */
const INSETS = {
  ios: { nested: 38, footer: 64 },
  android: { nested: 36, footer: 16 },
} as const satisfies Record<MobilePlatform, { nested: number; footer: number }>;

export function useListItemInsets(): { nested: number; footer: number } {
  return INSETS[useMobilePlatform()];
}

interface ListItemProps extends Omit<PressableProps, "style" | "children"> {
  leading: ReactNode;
  children: ReactNode;
  /** Dims the row when unavailable (e.g., computer offline). */
  dimmed?: boolean;
  /** Active row shown in the right pane of the iPad sidebar: subtle accent background (IPadSplit, track D Q3). */
  selected?: boolean;
}

export function ListItem({
  leading,
  children,
  dimmed = false,
  selected = false,
  ...pressable
}: ListItemProps) {
  const colors = useThemeColors();
  const platform = useMobilePlatform();
  const spec = styles[platform];
  return (
    <Pressable
      {...pressable}
      style={[spec.row, { backgroundColor: colors.surfaceCanvas }, dimmed && styles.common.dimmed]}
    >
      {/* Overlay tint on top of an opaque background so swipe-left actions underneath do not bleed through. */}
      {selected && (
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: colors.accentDim }]}
        />
      )}
      <View style={spec.leading}>{leading}</View>
      <View style={[styles.common.body, spec.body, { borderBottomColor: colors.line }]}>
        {children}
      </View>
    </Pressable>
  );
}

const styles = {
  common: StyleSheet.create({
    body: { flex: 1, minWidth: 0 },
    dimmed: { opacity: 0.55 },
  }),
  ios: StyleSheet.create({
    row: { flexDirection: "row", gap: 12, paddingLeft: 20 },
    leading: { paddingTop: 12 },
    body: {
      gap: 1,
      paddingVertical: 10,
      paddingRight: 16,
      borderBottomWidth: StyleSheet.hairlineWidth,
    },
  }),
  android: StyleSheet.create({
    row: {
      minHeight: androidMetrics["list-item-height"],
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 16,
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
    leading: {},
    body: { gap: 2 },
  }),
} as const;
