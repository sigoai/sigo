// A Space on the phone (board IOSSpaces, decision 0202): one row with one action, which leads to the page of the Space.
// At the right it says what waits or works inside.
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Icon, StateMark, type IconName } from "../ui/index.ts";
import { insideOf, insideWords, type TreeAgent } from "./computer-tree.ts";

/** A worktree is indented under its Space, as on the desktop (decision 0179). */
const INDENT = 24;

export function SpaceListRow({
  name,
  icon,
  agents,
  worktree = false,
  behind,
  off,
  last,
  testID,
  onPress,
}: {
  readonly name: string;
  readonly icon: IconName;
  readonly agents: readonly TreeAgent[];
  readonly worktree?: boolean;
  /** How many commits the Space is behind its remote. */
  readonly behind?: number | undefined;
  readonly off: boolean;
  readonly last: boolean;
  readonly testID: string;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  const inside = insideOf(agents);
  const said = inside && insideWords(inside);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[name, behind !== undefined && `${behind} behind`, said]
        .filter(Boolean)
        .join(", ")}
      testID={testID}
      onPress={onPress}
      className="active:bg-fill-regular"
      style={[styles.row, worktree && styles.worktree]}
    >
      <Icon accessible={false} name={icon} size={20} color={colors.fgSubtle} />
      <View
        style={[
          styles.body,
          !last && {
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: colors.lineHair,
          },
        ]}
      >
        <Text
          className={`min-w-0 flex-1 text-title ${inside?.mark === "needs" ? "font-semibold" : ""} ${off ? "text-fg-muted" : "text-fg"}`}
          numberOfLines={1}
        >
          {name}
        </Text>
        {behind !== undefined && (
          <Text className="text-body text-fg-muted" style={styles.count}>
            ↓{behind}
          </Text>
        )}
        {said && (
          <Text className="text-body text-fg-muted" style={styles.count}>
            {said}
          </Text>
        )}
        {inside && <StateMark state={inside.mark} />}
        {Platform.OS === "ios" && (
          <Icon accessible={false} name="chevron-forward" size={14} color={colors.fgSubtle} />
        )}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { height: 52, flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 16 },
  worktree: { paddingLeft: 16 + INDENT },
  body: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingRight: 16,
  },
  count: { fontVariant: ["tabular-nums"] },
});
