// Inbox summary card (decision 0036): one card per row, matching the desktop summary card fields (0035) -- status, title, question or last summary,
// elapsed time, and worktree. iOS follows the IOSInbox board (radius 20, padding 14, amber thin ring when attention is needed); Android follows
// the AndroidInbox board (Material 3: radius 16, padding 16, same thin ring). Request text has a "?" prefix and up to three lines.
// In-card actions (reply keys) live in a footer outside the main pressable area so tapping a key does not trigger card navigation.
import type { ReactNode } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type PressableProps,
  type AccessibilityState,
} from "react-native";

import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { MIN_HIT_TARGET } from "../../foundation/hitTarget.ts";
import { RAD } from "../../foundation/radius.ts";

interface SummaryCardReplyKey {
  glyph: string;
  label: string;
  onPress: () => void;
  wide?: boolean;
  disabled?: boolean;
  busy?: boolean;
  testID?: string;
}

export interface SummaryCardProps {
  /** Leading square tile (InitialTile). */
  leading: ReactNode;
  /** Title element (typically UnreadTitle), filling remaining width in the title row. */
  title: ReactNode;
  /** Status dot; placed on the title row on iOS and the meta row on Android. */
  status: ReactNode;
  /** Elapsed duration; hidden when empty. Uses attention color when waiting on you. */
  time: string;
  /** Question (when Needs you) or last summary; pass null when absent. */
  request: string | null;
  /** Tag before the meta line (Needs you / error category). */
  tag?: ReactNode;
  /** Meta line text (worktree directory, helper, progress, computer). */
  meta: string;
  /** Needs you: amber thin ring + "?" prefix on request, expanded to 3 lines. */
  attention?: boolean;
  /** Quick reply keys below the body, each independently accessible; outside the card pressable area. */
  replyKeys?: readonly SummaryCardReplyKey[];
  replyKeysTestID?: string;
  /** Footer hint below reply keys; outside the card pressable area. */
  footer?: ReactNode;
  /** Sidebar card shares inset and corner radius so switching selection does not shift content. */
  variant?: "sidebar";
  /** Item currently shown in the detail pane: subtle accent tint background. */
  selected?: boolean;
  /** Unavailable (e.g., computer offline): dims the whole card. */
  dimmed?: boolean;
  disabled?: boolean;
  onPress: () => void;
  onLongPress?: (() => void) | undefined;
  accessibilityLabel: string;
  accessibilityState?: AccessibilityState;
  accessibilityActions?: PressableProps["accessibilityActions"];
  onAccessibilityAction?: PressableProps["onAccessibilityAction"];
  /** Attached to the card body pressable; action keys use `${testID}-key-...` naming. */
  testID?: string;
}

export function SummaryCard({
  leading,
  title,
  status,
  time,
  request,
  tag,
  meta,
  attention = false,
  replyKeys,
  replyKeysTestID,
  footer,
  variant,
  selected = false,
  dimmed = false,
  disabled = false,
  onPress,
  onLongPress,
  accessibilityLabel,
  accessibilityState,
  accessibilityActions,
  onAccessibilityAction,
  testID,
}: SummaryCardProps) {
  const colors = useThemeColors();
  const platform = useMobilePlatform();
  const spec = styles[platform];
  const hasReplyKeys = replyKeys !== undefined && replyKeys.length > 0;
  return (
    <View
      style={[
        styles.common.card,
        spec.card,
        variant === "sidebar" && styles.sidebar.card,
        {
          backgroundColor:
            variant === "sidebar" && selected
              ? (colors.surfaceSidebar ?? colors.surfaceCanvas)
              : colors.surfaceCard,
        },
        attention && { borderColor: colors.statusAttentionRing },
        dimmed && styles.common.dimmed,
      ]}
    >
      {selected && (
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            variant === "sidebar" && styles.sidebar.selection,
            { backgroundColor: colors.accentDim },
          ]}
        />
      )}
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled, selected, ...accessibilityState }}
        {...(accessibilityActions && { accessibilityActions })}
        {...(onAccessibilityAction && { onAccessibilityAction })}
        disabled={disabled}
        onPress={onPress}
        {...(onLongPress && { onLongPress })}
        style={[styles.common.press, spec.press]}
      >
        <View style={[styles.common.header, spec.header]}>
          <View style={spec.leading}>{leading}</View>
          <View style={styles.common.body}>
            <View style={styles.common.line}>
              {title}
              {platform === "ios" && status}
              {time !== "" && (
                <Text numberOfLines={1} className={timeClass(platform, attention)}>
                  {time}
                </Text>
              )}
            </View>
            <View style={styles.common.line}>
              {platform === "android" && status}
              {tag}
              <Text numberOfLines={1} className="shrink text-label text-fg-subtle">
                {meta}
              </Text>
            </View>
          </View>
        </View>
        {request && (
          <Text
            numberOfLines={attention ? 3 : 2}
            className={attention ? "text-callout text-fg" : "text-body text-fg-request"}
          >
            {attention && <Text className="font-semibold text-status-attention">{"? "}</Text>}
            {request}
          </Text>
        )}
      </Pressable>
      {(hasReplyKeys || footer !== undefined) && (
        <View style={[styles.common.footer, spec.footer]}>
          {hasReplyKeys && (
            <View
              accessibilityRole="toolbar"
              accessibilityLabel="Reply keys"
              style={styles.common.keys}
              testID={replyKeysTestID}
            >
              {replyKeys.map((key) => {
                const keyDisabled = disabled || (key.disabled ?? false);
                return (
                  <Pressable
                    key={key.label}
                    testID={key.testID}
                    accessibilityRole="button"
                    accessibilityLabel={key.label}
                    accessibilityState={{ disabled: keyDisabled, busy: key.busy ?? false }}
                    disabled={keyDisabled}
                    hitSlop={KEY_HIT_SLOP}
                    onPress={key.onPress}
                    style={[
                      styles.common.key,
                      spec.key,
                      { backgroundColor: colors.fillKey },
                      key.wide && styles.common.wideKey,
                      keyDisabled && styles.common.dimmed,
                    ]}
                  >
                    <Text className="text-body text-fg font-mono-medium">{key.glyph}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          {footer}
        </View>
      )}
    </View>
  );
}

/** Duration text style per board: iOS label / 600, Android label / 500; uses attention color when waiting on you. */
function timeClass(platform: "ios" | "android", attention: boolean): string {
  const weight = platform === "ios" ? "font-semibold" : "font-medium";
  return attention
    ? `shrink-0 text-label ${weight} text-status-attention`
    : `shrink-0 text-label text-fg-subtle`;
}

// Regular keys in a 320pt sidebar can be slightly narrower than 44pt, padded via the 8pt gap between adjacent keys.
const KEY_HIT_SLOP = { left: 2, right: 2 };

const styles = {
  common: StyleSheet.create({
    card: {
      marginHorizontal: 16,
      marginVertical: 4,
      borderWidth: 1,
      borderColor: "transparent",
      overflow: "hidden",
    },
    press: { gap: 8 },
    header: { flexDirection: "row", alignItems: "center" },
    body: { flex: 1, minWidth: 0, gap: 1 },
    line: { flexDirection: "row", alignItems: "center", gap: 6 },
    footer: { paddingTop: 12, gap: 8 },
    keys: { flexDirection: "row", gap: 8 },
    key: {
      flex: 1,
      minWidth: 0,
      alignItems: "center",
      justifyContent: "center",
      borderRadius: 12,
    },
    wideKey: { flex: 1.2 },
    dimmed: { opacity: 0.55 },
  }),
  sidebar: StyleSheet.create({
    card: { marginHorizontal: 8, borderRadius: RAD.card, overflow: "visible" },
    selection: { borderRadius: RAD.card },
  }),
  ios: StyleSheet.create({
    card: { borderRadius: 20 },
    press: { padding: 14, gap: 8 },
    header: { gap: 10 },
    leading: {},
    key: { minHeight: MIN_HIT_TARGET },
    footer: { paddingHorizontal: 14, paddingBottom: 14 },
  }),
  android: StyleSheet.create({
    card: { borderRadius: 16 },
    press: { padding: 16, gap: 8 },
    header: { gap: 12 },
    leading: {},
    key: { minHeight: 48 },
    footer: { paddingHorizontal: 16, paddingBottom: 16 },
  }),
} as const;
