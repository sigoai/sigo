// Filter header, Android (AndroidInbox board): M3 top app bar plus a horizontally scrollable row of filter chips,
// with a checkmark on the selected chip.
import { View } from "react-native";

import { TopAppBar } from "../top-app-bar/TopAppBar.android.tsx";
import { FilterChips } from "./FilterChips.tsx";
import type { FilterHeaderProps } from "./filterHeaderProps.ts";

export function FilterHeader({ title, filter, actions }: FilterHeaderProps) {
  return (
    <View>
      <TopAppBar title={title} {...(actions && { actions })} />
      {filter && <FilterChips filter={filter} />}
    </View>
  );
}
