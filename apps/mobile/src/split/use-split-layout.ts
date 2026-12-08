import { useWindowDimensions } from "react-native";

import { splitLayout, type SplitLayout } from "./split-layout.ts";

/** Whether the current window should use split layout or phone bottom tabs; recomputed on resize, rotation, or multitasking split. */
export function useSplitLayout(): SplitLayout {
  return splitLayout(useWindowDimensions().width);
}
