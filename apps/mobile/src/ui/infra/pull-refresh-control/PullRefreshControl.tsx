// Pull-to-refresh control: themed wrapper around RN's built-in `RefreshControl`.
// `refreshing` is controlled: drive it from a real query's `isRefetching`, never clear it with `setTimeout`.
// Forward all remaining props (especially style and children) verbatim: on Android ScrollView clones
// `refreshControl` into a SwipeRefreshLayout wrapper, and dropping `children` prevents the inner scroller from mounting.
import { RefreshControl, type RefreshControlProps } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";

export function PullRefreshControl({
  refreshing,
  onRefresh,
  ...hostProps
}: Omit<RefreshControlProps, "tintColor" | "colors" | "progressBackgroundColor" | "onRefresh"> & {
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const colors = useThemeColors();
  return (
    <RefreshControl
      {...hostProps}
      refreshing={refreshing}
      onRefresh={onRefresh}
      tintColor={colors.fgMuted}
      colors={[colors.fgMuted]}
      progressBackgroundColor={colors.surfaceCard}
    />
  );
}
