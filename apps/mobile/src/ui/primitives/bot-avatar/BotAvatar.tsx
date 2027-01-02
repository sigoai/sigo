// Deterministic halftone circle avatar for Bots on mobile (Decisions 0051, 0052, 0053, 0269; boards MarkIcon, IOSBotsList,
// IOSBotChat). Shares `botHalftonePath` with Web so the same Bot renders the exact same dot pattern everywhere.
import {
  BOT_BEAT_MS,
  BOT_BEAT_PICTURES,
  botBeatDelay,
  botHalftonePath,
  type BotAvatarTone,
} from "@sigo/bots/contract";
import { type ReactNode, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { steps, useReducedMotion } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";

const SIZES = {
  xs: { px: 16, grid: 7 },
  sm: { px: 22, grid: 7 },
  bar: { px: 32, grid: 9 },
  md: { px: 44, grid: 9 },
  lg: { px: 52, grid: 11 },
  xl: { px: 64, grid: 11 },
} as const;

export type BotAvatarSize = keyof typeof SIZES;

export interface BotAvatarProps {
  /** Deterministic halftone seed (1..9999). */
  readonly seed: number;
  /** Accent tone index mapping to semantic `fgBot1`..`fgBot5` tokens. */
  readonly tone: BotAvatarTone;
  /** Visual diameter: `xs` (16), `sm` (22 capsule/sidebar), `bar` (32 `PageTitle`), `md` (44 list row), `lg` (52 sheet), `xl` (64 dialog). */
  readonly size?: BotAvatarSize | undefined;
  /** Desaturated state for offline or paused Bots (`IOSBotsList` `localOffline` / `quotaExhausted`). */
  readonly muted?: boolean | undefined;
  /** Its dots close and open. Only where the mark says what the Bot does now: its row in a list, and the last line of its chat. */
  readonly working?: boolean | undefined;
  /** Its place in a list, so that the beat goes down the rows. */
  readonly row?: number | undefined;
  readonly testID?: string | undefined;
}

export function BotAvatar({
  seed,
  tone,
  size = "md",
  muted = false,
  working = false,
  row = 0,
  testID,
}: BotAvatarProps) {
  const colors = useThemeColors();
  const still = useReducedMotion();
  const spec = SIZES[size];
  const toneColors: Record<BotAvatarTone, string> = {
    1: colors.fgBot1,
    2: colors.fgBot2,
    3: colors.fgBot3,
    4: colors.fgBot4,
    5: colors.fgBot5,
  };
  const fill = muted ? colors.fgSubtle : toneColors[tone];
  const moves = working && !muted && !still;
  // All pictures lie side by side and are drawn once; only the strip moves.
  const pictures = moves ? BOT_BEAT_PICTURES : 1;
  const width = spec.px * pictures;
  const dots = (
    <Svg width={width} height={spec.px} viewBox={`0 0 ${24 * pictures} 24`}>
      <Path d={botHalftonePath(seed, spec.grid, pictures)} fill={fill} />
    </Svg>
  );
  return (
    <View
      testID={testID}
      accessible={false}
      style={[{ width: spec.px, height: spec.px }, styles.root, muted && styles.muted]}
    >
      {moves ? (
        <Strip picture={spec.px} row={row}>
          {dots}
        </Strip>
      ) : (
        dots
      )}
    </View>
  );
}

/** Shows one picture after the other, forward and back, then rests (decision 0269). */
function Strip({
  picture,
  row,
  children,
}: {
  /** The width of one picture. */
  readonly picture: number;
  readonly row: number;
  readonly children: ReactNode;
}) {
  // Every mark counts from the same moment, so a Bot that starts to work later keeps the beat of the others.
  const [since] = useState(() => Date.now() % BOT_BEAT_MS);
  const last = BOT_BEAT_PICTURES - 1;
  const open = { transform: [{ translateX: 0 }] };
  return (
    <Animated.View
      testID="bot-avatar-beat"
      style={{
        width: picture * BOT_BEAT_PICTURES,
        animationName: {
          "0%": { ...open, animationTimingFunction: steps(last) },
          "28%": {
            transform: [{ translateX: -picture * last }],
            animationTimingFunction: steps(last),
          },
          "56%": open,
          "100%": open,
        },
        animationDuration: BOT_BEAT_MS,
        animationDelay: botBeatDelay(row) - since - BOT_BEAT_MS,
        animationIterationCount: "infinite",
      }}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  root: { flexShrink: 0, overflow: "hidden" },
  muted: { opacity: 0.55 },
});
