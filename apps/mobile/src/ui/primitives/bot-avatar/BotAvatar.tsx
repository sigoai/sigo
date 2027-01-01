// Deterministic halftone circle avatar for Bots on mobile (Decisions 0051, 0052, 0053, 0265; boards MarkIcon, IOSBotsList,
// IOSBotChat). Shares `botHalftonePath` with Web so the same Bot renders the exact same dot pattern everywhere.
import { BOT_WAVE_PICTURES, botHalftonePath, type BotAvatarTone } from "@sigo/bots/contract";
import { StyleSheet, View } from "react-native";
import Animated, { steps, useReducedMotion } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { motionDurations } from "../../foundation/motionTokens.ts";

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
  /** Its wave runs. Only where the mark stands for the Bot itself: its row in a list and the bar of its page. */
  readonly working?: boolean | undefined;
  readonly testID?: string | undefined;
}

export function BotAvatar({
  seed,
  tone,
  size = "md",
  muted = false,
  working = false,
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
  // All pictures of one round lie side by side and are drawn once; only the strip moves.
  const pictures = moves ? BOT_WAVE_PICTURES : 1;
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
        <Animated.View
          testID="bot-avatar-wave"
          style={{
            width,
            animationName: {
              from: { transform: [{ translateX: 0 }] },
              to: { transform: [{ translateX: -width }] },
            },
            animationDuration: motionDurations.botWave,
            animationTimingFunction: steps(BOT_WAVE_PICTURES),
            animationIterationCount: "infinite",
          }}
        >
          {dots}
        </Animated.View>
      ) : (
        dots
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flexShrink: 0, overflow: "hidden" },
  muted: { opacity: 0.55 },
});
