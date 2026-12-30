// A person by the first letter of their name (board MarkIcon, `who=person`).
import { StyleSheet, Text, View } from "react-native";

import { useElevations } from "../../../platform/theme/elevation.ts";
import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";

/** From this size on it stands for an account, where the letter is the picture and not a hint beside a name. */
const ACCOUNT_SIZE = 40;

export function PersonMark({
  name,
  size = 26,
  raised = false,
}: {
  readonly name: string;
  readonly size?: number;
  /** Stands on the ground of a page, and not in a row. */
  readonly raised?: boolean;
}) {
  const colors = useThemeColors();
  const elevations = useElevations();
  const first = name.trim().codePointAt(0);
  const account = size >= ACCOUNT_SIZE;
  return (
    <View
      accessible={false}
      testID="person-mark"
      className={`items-center justify-center rounded-full ${raised ? "bg-fill-chip" : "bg-fill-strong"}`}
      style={[
        { width: size, height: size },
        raised && {
          boxShadow: elevations.overlay,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: colors.lineGlass ?? colors.line,
        },
      ]}
    >
      {/* A drawing, not text to read: it stays inside its circle at every text size. */}
      <Text
        allowFontScaling={false}
        className={`font-semibold ${account ? "text-fg" : "text-fg-muted"}`}
        style={{ fontSize: account ? Math.round(size * 0.44) : size / 2, lineHeight: size }}
      >
        {first === undefined ? "" : String.fromCodePoint(first).toUpperCase()}
      </Text>
    </View>
  );
}
