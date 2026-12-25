import { Platform, StyleSheet, Text, View } from "react-native";

import { androidMetrics } from "../platform/theme/shape.generated.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { ActionMenu, Icon, MIN_HIT_TARGET, statusColor } from "../ui/index.ts";
import type { ComputerRemoval } from "./use-computer-removal.ts";

const MORE_SIZE = Platform.OS === "android" ? androidMetrics["hit-target"] : MIN_HIT_TARGET;

export function ComputerSectionHeader({
  name,
  via,
  tone,
  removal,
  testID,
}: {
  readonly name: string;
  readonly via: string;
  readonly tone: "online" | "attention" | "offline";
  readonly removal: ComputerRemoval;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  const dotColor =
    tone === "online"
      ? colors.statusDone
      : tone === "attention"
        ? colors[statusColor("attention")]
        : colors.fgSubtle;
  return (
    <View style={styles.sectionHeader} testID={testID}>
      <Icon accessible={false} name="laptop-outline" size={16} color={colors.fgMuted} />
      <Text className="shrink text-label font-semibold text-fg-muted" numberOfLines={1}>
        {name}
      </Text>
      <View style={[styles.statusDot, { backgroundColor: dotColor }]} />
      <Text className="min-w-0 flex-1 text-label text-fg-muted" numberOfLines={1}>
        {removal.removing ? "Removing…" : via}
      </Text>
      {removal.removing ? (
        // Keeps the height of the row while the dots are away.
        <View style={styles.more} />
      ) : (
        removal.ask && (
          <ActionMenu
            title={name}
            actions={[{ key: "remove", label: "Remove…", tone: "destructive" }]}
            onAction={removal.ask}
            testID={`${testID}-more`}
            accessibilityLabel={`More for ${name}`}
          >
            <View style={styles.more}>
              <Icon
                accessible={false}
                name="ellipsis-horizontal"
                size={20}
                color={colors.fgMuted}
              />
            </View>
          </ActionMenu>
        )
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 4,
    paddingTop: 6,
  },
  more: { width: MORE_SIZE, height: MORE_SIZE, alignItems: "center", justifyContent: "center" },
  statusDot: { width: 7, height: 7, borderRadius: 999 },
});
