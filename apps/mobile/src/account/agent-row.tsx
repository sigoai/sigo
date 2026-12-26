// One agent or terminal as a row (rule T5): its mark, its name, the last line it said, and one state or time at the
// right. The page of a Space and the tree of the iPad sidebar show the same row.
import { Pressable, StyleSheet, Text, View } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { AgentMark, StateMark, type AgentMarkState } from "../ui/index.ts";
import type { TreeAgent } from "./computer-tree.ts";

export const MARK_WORDS: Record<AgentMarkState, string> = {
  needs: "Needs you",
  working: "Working",
};

const MARK_SIZE = 24;

export function AgentRow({
  agent,
  lead,
  off,
  line,
  joined,
  testID,
  onPress,
}: {
  readonly agent: Pick<TreeAgent, "name" | "agent" | "line" | "mark" | "time" | "strong">;
  /** Space before the mark. */
  readonly lead: number;
  readonly off: boolean;
  /** Draws the separator under the row. */
  readonly line: boolean;
  /** The row above, or below, is a pane of the same tab: a line joins their marks. */
  readonly joined?: { readonly above: boolean; readonly below: boolean };
  readonly testID: string;
  /** Undefined when nothing can be opened, such as a terminal that ended. */
  readonly onPress: (() => void) | undefined;
}) {
  const colors = useThemeColors();
  const state = agent.mark ? MARK_WORDS[agent.mark] : agent.time && `${agent.time} ago`;
  const join = {
    left: lead + MARK_SIZE / 2 - JOIN_WIDTH / 2,
    backgroundColor: colors.fgSubtle,
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[agent.name, state, agent.line].filter(Boolean).join(", ")}
      {...(!onPress && { disabled: true, accessibilityState: { disabled: true } })}
      testID={testID}
      onPress={onPress}
      className="active:bg-fill-regular"
      style={[styles.row, { paddingLeft: lead }]}
    >
      <AgentMark agent={agent.agent} quiet={off} />
      {joined?.above && <View style={[styles.join, styles.joinAbove, join]} />}
      {joined?.below && <View style={[styles.join, styles.joinBelow, join]} />}
      <View
        style={[
          styles.text,
          line && {
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: colors.lineHair,
          },
        ]}
      >
        <View className="flex-row items-center gap-2">
          <Text
            className={`flex-1 text-title ${agent.strong ? "font-semibold" : ""} ${off ? "text-fg-muted" : "text-fg"}`}
            numberOfLines={1}
          >
            {agent.name}
          </Text>
          {agent.mark && <StateMark state={agent.mark} />}
          {agent.time !== "" && (
            <Text className="text-label text-fg-muted" style={styles.time}>
              {agent.time}
            </Text>
          )}
        </View>
        {agent.line !== undefined && (
          <Text className="text-body text-fg-muted" numberOfLines={1}>
            {agent.line}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

const JOIN_WIDTH = 1.5;
/** From the middle of a row to where the line starts: half a mark and a gap of 5. */
const JOIN_GAP = MARK_SIZE / 2 + 5;

const styles = StyleSheet.create({
  row: { minHeight: 66, flexDirection: "row", alignItems: "center", gap: 12 },
  // Each row draws its own half, so the line holds at every text size.
  join: { position: "absolute", width: JOIN_WIDTH },
  joinAbove: { top: 0, bottom: "50%", marginBottom: JOIN_GAP },
  joinBelow: { top: "50%", bottom: 0, marginTop: JOIN_GAP },
  text: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    justifyContent: "center",
    gap: 1,
    paddingVertical: 11,
    paddingRight: 16,
  },
  time: { fontVariant: ["tabular-nums"] },
});
