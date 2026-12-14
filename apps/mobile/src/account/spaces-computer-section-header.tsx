import { StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, statusColor } from "../ui/index.ts";

export function ComputerSectionHeader({
  name,
  via,
  tone,
  testID,
}: {
  readonly name: string;
  readonly via: string;
  readonly tone: "online" | "attention" | "offline";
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
      <Text className="text-label font-semibold text-fg-muted" numberOfLines={1}>
        {name}
      </Text>
      <View style={[styles.statusDot, { backgroundColor: dotColor }]} />
      <Text className="min-w-0 flex-1 text-label text-fg-muted" numberOfLines={1}>
        {via}
      </Text>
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
  statusDot: { width: 7, height: 7, borderRadius: 999 },
});
