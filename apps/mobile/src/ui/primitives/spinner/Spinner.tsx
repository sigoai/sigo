// Single source of truth for spinners; colors come only from theme tokens by tone, never passed by callers.
import { ActivityIndicator } from "react-native";

import type { ThemePalette } from "../../../platform/theme/palette.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";

export type SpinnerTone = "accent" | "neutral";

const TONE_COLOR: Record<SpinnerTone, keyof ThemePalette> = {
  accent: "fillPrimary",
  neutral: "fgMuted",
};

interface SpinnerProps {
  readonly tone?: SpinnerTone;
  readonly testID?: string;
  /** Screen-reader label; omitted spinners are excluded from the a11y tree. */
  readonly accessibilityLabel?: string;
}

export function Spinner({ tone = "accent", testID, accessibilityLabel }: SpinnerProps) {
  return (
    <ThemedSpinner
      color={TONE_COLOR[tone]}
      testID={testID}
      accessibilityLabel={accessibilityLabel}
    />
  );
}

/** Spinner on filled surfaces: internal to UI primitives only (Button derives from variant), not publicly exported. */
export function OnFillSpinner({ foreground }: { readonly foreground: keyof ThemePalette }) {
  return <ThemedSpinner color={foreground} />;
}

function ThemedSpinner({
  color,
  testID,
  accessibilityLabel,
}: {
  readonly color: keyof ThemePalette;
  readonly testID?: string | undefined;
  readonly accessibilityLabel?: string | undefined;
}) {
  const colors = useThemeColors();
  return (
    <ActivityIndicator
      testID={testID}
      color={colors[color]}
      accessible={accessibilityLabel !== undefined}
      accessibilityLabel={accessibilityLabel}
    />
  );
}
