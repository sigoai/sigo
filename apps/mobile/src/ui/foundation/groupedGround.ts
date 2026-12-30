import type { ColorValue } from "react-native";

import { useResolvedTheme } from "../../platform/theme/themeState.ts";
import { useThemeColors } from "../../platform/theme/useThemeColors.ts";

/** The ground under white cards on a raised surface. In the dark it is that of every raised surface, and cards are lighter. */
export function useGroupedGround(): ColorValue {
  const colors = useThemeColors();
  return useResolvedTheme() === "dark" ? colors.surfaceModal : colors.surfaceGrouped;
}
