import type { ReactNode } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import { androidMetrics } from "../platform/theme/shape.generated.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { ActionMenu, Icon, MIN_HIT_TARGET } from "../ui/index.ts";
import type { ComputerRemoval } from "./use-computer-removal.ts";

const MORE_SIZE = Platform.OS === "android" ? androidMetrics["hit-target"] : MIN_HIT_TARGET;

/** A computer is a heading, not a row (board IOSSpaces): its name, and a note only when something is not as usual. */
export function ComputerSectionHeader({
  name,
  note,
  foot,
  removal,
  testID,
}: {
  readonly name: string;
  readonly note: string;
  /** One sentence under the name, such as what an offline computer still does. */
  readonly foot?: ReactNode;
  readonly removal: ComputerRemoval;
  readonly testID: string;
}) {
  const colors = useThemeColors();
  const said = removal.removing ? "Removing…" : note;
  return (
    <View style={styles.block}>
      <View style={styles.header} testID={testID}>
        <Icon accessible={false} name="laptop-outline" size={18} color={colors.fgMuted} />
        <Text
          accessibilityRole="header"
          className="min-w-0 flex-1 text-body font-semibold text-fg-muted"
          numberOfLines={1}
        >
          {name}
        </Text>
        {said !== "" && <Text className="text-body text-fg-muted">{said}</Text>}
        {removal.ask && !removal.removing && (
          <View style={styles.more}>
            <ActionMenu
              title={name}
              actions={[{ key: "remove", label: "Remove…", tone: "destructive" }]}
              onAction={removal.ask}
              testID={`${testID}-more`}
              accessibilityLabel={`More for ${name}`}
            >
              <View style={styles.moreTarget}>
                <Icon
                  accessible={false}
                  name="ellipsis-horizontal"
                  size={20}
                  color={colors.fgMuted}
                />
              </View>
            </ActionMenu>
          </View>
        )}
      </View>
      {foot !== undefined && <Text className="px-1 text-label text-fg-muted">{foot}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: 4, paddingTop: 16 },
  header: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 4 },
  // The target is larger than the line, so the heading keeps the height of its text.
  more: { marginVertical: -14, marginRight: -12, marginLeft: -4 },
  moreTarget: {
    width: MORE_SIZE,
    height: MORE_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
});
