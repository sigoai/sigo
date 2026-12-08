// Cross-platform entry for FilterHeader: Metro resolves `.ios.tsx` / `.android.tsx` by suffix. This file is for typechecking
// and tests, selecting the matching implementation via ThemeProvider platform and exporting the same symbol.
import { useMobilePlatform } from "../../../platform/theme/themeState.ts";
import { FilterHeader as AndroidFilterHeader } from "./FilterHeader.android.tsx";
import { FilterHeader as IosFilterHeader } from "./FilterHeader.ios.tsx";
import type { FilterHeaderProps } from "./filterHeaderProps.ts";

export function FilterHeader(props: FilterHeaderProps) {
  return useMobilePlatform() === "android" ? (
    <AndroidFilterHeader {...props} />
  ) : (
    <IosFilterHeader {...props} />
  );
}
