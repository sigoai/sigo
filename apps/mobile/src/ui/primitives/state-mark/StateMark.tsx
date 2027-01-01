// What an agent is doing (board StateMark, decision 0179). What stands still is one dot; only what works moves:
// the amber braille spinner of the desktop, 2 dots wide and 3 high. Done and idle have no mark on the phone (rule T6).
import { useState } from "react";
import { View } from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations } from "../../foundation/motionTokens.ts";
import { statusColor } from "../status-badge/StatusBadge.tsx";

export type AgentMarkState = "needs" | "working";

const RADIUS = 1.35;
/** The ten braille frames of the desktop (decision 0008). Bits 0-2 run down the left, 3-5 down the right. */
const FRAMES = [0x0b, 0x19, 0x39, 0x38, 0x3c, 0x34, 0x26, 0x27, 0x07, 0x0f] as const;

/** A dot is either on or off, and each frame holds until the next. */
const DOTS = [0, 1, 2, 3, 4, 5].map((dot) => ({
  dot,
  x: dot < 3 ? 2 : 6,
  y: 3 + (dot % 3) * 4,
  frames: Object.fromEntries(
    [...FRAMES, FRAMES[0]].map((mask, index) => [
      `${(index * 100) / FRAMES.length}%`,
      { opacity: (mask >> dot) & 1 },
    ]),
  ),
}));

export function StateMark({
  state,
  height = 16,
}: {
  readonly state: AgentMarkState;
  /** Of the spinner. */
  readonly height?: number;
}) {
  /** The board draws in a box of 8 by 14. */
  const unit = height / 14;
  const colors = useThemeColors();
  const still = useReducedMotion();
  // Every mark is at the same frame, also one that comes later.
  const [animationDelay] = useState(() => -(Date.now() % motionDurations.stateMark));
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
      className="items-center justify-center"
      style={{ width: 8 * unit, height }}
    >
      {still ? (
        <View
          className="h-[7px] w-[7px] rounded-full"
          style={{ backgroundColor: colors[statusColor("active")] }}
        />
      ) : (
        DOTS.map(({ dot, x, y, frames }) => (
          <Animated.View
            key={dot}
            style={{
              position: "absolute",
              left: (x - RADIUS) * unit,
              top: (y - RADIUS) * unit,
              width: 2 * RADIUS * unit,
              height: 2 * RADIUS * unit,
              borderRadius: RADIUS * unit,
              backgroundColor: colors[statusColor("active")],
              animationName: frames,
              animationDuration: motionDurations.stateMark,
              animationDelay,
              animationTimingFunction: "step-end",
              animationIterationCount: "infinite",
            }}
          />
        ))
      )}
    </View>
  );
}
