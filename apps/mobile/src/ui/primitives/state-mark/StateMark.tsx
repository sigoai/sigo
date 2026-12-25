// What an agent is doing (board StateMark, decision 0179). What stands still is one dot; only what works moves:
// six amber dots, 2 wide and 3 high, whose light goes up and down. Done and idle have no mark on the phone (rule T6).
import { View } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations } from "../../foundation/motionTokens.ts";
import { statusColor } from "../status-badge/StatusBadge.tsx";

export type AgentMarkState = "needs" | "working";

const HEIGHT = 16;
/** The board draws in a box of 8 by 14. */
const UNIT = HEIGHT / 14;
const RADIUS = 1.8;
const COLUMNS = [1.7, 6.3] as const;

const END = {
  "0%": { opacity: 1, transform: [{ scale: 1 }] },
  "60%": { opacity: 0.4, transform: [{ scale: 0.42 }] },
  "100%": { opacity: 0.4, transform: [{ scale: 0.42 }] },
};
const MIDDLE = {
  "0%": { opacity: 0.5, transform: [{ scale: 0.5 }] },
  "50%": { opacity: 1, transform: [{ scale: 1 }] },
  "100%": { opacity: 0.5, transform: [{ scale: 0.5 }] },
};

/** From the top row down. `still` is also what reduced motion shows: the light at the top. */
const ROWS = [
  { y: 2.4, still: { scale: 1, opacity: 1 }, name: END, direction: "alternate" },
  { y: 7, still: { scale: 0.68, opacity: 0.7 }, name: MIDDLE, direction: "alternate" },
  { y: 11.6, still: { scale: 0.42, opacity: 0.4 }, name: END, direction: "alternate-reverse" },
] as const;

export function StateMark({ state }: { readonly state: AgentMarkState }) {
  const colors = useThemeColors();
  const still = useReducedMotion();
  if (state === "needs")
    return (
      <View
        accessible={false}
        testID="state-mark-needs"
        className="h-[8px] w-[8px] rounded-full bg-status-attention"
      />
    );
  return (
    <View
      accessible={false}
      testID="state-mark-working"
      style={{ width: 8 * UNIT, height: HEIGHT }}
    >
      {ROWS.map((row) =>
        COLUMNS.map((x) => (
          <Animated.View
            key={`${x}:${row.y}`}
            style={[
              {
                position: "absolute",
                left: (x - RADIUS) * UNIT,
                top: (row.y - RADIUS) * UNIT,
                width: 2 * RADIUS * UNIT,
                height: 2 * RADIUS * UNIT,
                borderRadius: RADIUS * UNIT,
                backgroundColor: colors[statusColor("active")],
                opacity: row.still.opacity,
                transform: [{ scale: row.still.scale }],
              },
              !still && {
                animationName: row.name,
                animationDuration: motionDurations.stateMark,
                animationTimingFunction: "linear",
                animationIterationCount: "infinite",
                animationDirection: row.direction,
              },
            ]}
          />
        )),
      )}
    </View>
  );
}
