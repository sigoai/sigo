// Shared props contract for both Icon platform implementations.
import type { StyleProp, ViewStyle } from "react-native";

import type { IconName } from "../../foundation/iconName.ts";

export interface IconProps {
  readonly name: IconName;
  /** Size (pt): font size for Ionicons, bounding box side length for SF Symbol. */
  readonly size: number;
  readonly color: string;
  /** Layout styles only (margin / positioning / transform). */
  readonly style?: StyleProp<ViewStyle>;
  /** Pass false for purely decorative icons so screen readers skip them. */
  readonly accessible?: boolean;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}
