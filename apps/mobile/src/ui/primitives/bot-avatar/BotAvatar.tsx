// Deterministic halftone circle avatar for Bots on mobile (Decisions 0051, 0052, 0053; boards IOSBotsList, IOSBotChat).
// Shares `botHalftonePath` with Web so the same Bot renders the exact same dot pattern across phone, tablet, and desktop.
import { botHalftonePath, type BotAvatarTone } from "@sigo/bots/contract";
import { StyleSheet, View } from "react-native";
import Svg, { Path } from "react-native-svg";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";

const SIZES = {
  xs: { px: 16, grid: 7 },
  sm: { px: 22, grid: 7 },
  bar: { px: 28, grid: 9 },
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
  /** Visual diameter: `xs` (16), `sm` (22 capsule/sidebar), `bar` (28 `PageTitle`), `md` (44 list row), `lg` (52 sheet), `xl` (64 dialog). */
  readonly size?: BotAvatarSize | undefined;
  /** Desaturated state for offline or paused Bots (`IOSBotsList` `localOffline` / `quotaExhausted`). */
  readonly muted?: boolean | undefined;
  readonly testID?: string | undefined;
}

export function BotAvatar({ seed, tone, size = "md", muted = false, testID }: BotAvatarProps) {
  const colors = useThemeColors();
  const spec = SIZES[size];
  const toneColors: Record<BotAvatarTone, string> = {
    1: colors.fgBot1,
    2: colors.fgBot2,
    3: colors.fgBot3,
    4: colors.fgBot4,
    5: colors.fgBot5,
  };
  const fill = muted ? colors.fgSubtle : toneColors[tone];
  const path = botHalftonePath(seed, spec.grid);
  return (
    <View
      testID={testID}
      accessible={false}
      style={[{ width: spec.px, height: spec.px }, styles.root, muted && styles.muted]}
    >
      <Svg width={spec.px} height={spec.px} viewBox="0 0 24 24">
        <Path d={path} fill={fill} />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flexShrink: 0, alignItems: "center", justifyContent: "center" },
  muted: { opacity: 0.55 },
});
