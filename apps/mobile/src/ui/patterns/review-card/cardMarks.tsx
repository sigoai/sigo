import { Text } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";

/** The marks of a verdict are neutral and differ in shape; red is for errors and for what needs you (rule A15). */
export function VerdictMark({
  verdict,
  size,
}: {
  readonly verdict: "met" | "not_met" | "not_verified";
  readonly size: number;
}) {
  const colors = useThemeColors();
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth={2.4}
      strokeLinejoin="round"
      accessible={false}
    >
      {verdict === "met" && (
        <Path d="M20 6 9 17l-5-5" stroke={colors.statusDone} strokeLinecap="round" />
      )}
      {verdict === "not_met" && (
        <>
          <Circle cx={12} cy={12} r={10} fill={colors.fg} />
          <Path d="M8.5 8.5l7 7M15.5 8.5l-7 7" stroke={colors.surfaceCard} strokeLinecap="round" />
        </>
      )}
      {verdict === "not_verified" && (
        <Circle cx={12} cy={12} r={8.5} stroke={colors.fg} strokeDasharray="3.5 3.2" />
      )}
    </Svg>
  );
}

/** How many lines a change adds and removes. */
export function LineCounts({
  added,
  removed,
}: {
  readonly added: number;
  readonly removed: number;
}) {
  return (
    <Text className="text-body">
      <Text className="text-fg-diff-added">+{added}</Text>{" "}
      <Text className="text-fg-diff-removed">
        {"\u2212"}
        {removed}
      </Text>
    </Text>
  );
}
