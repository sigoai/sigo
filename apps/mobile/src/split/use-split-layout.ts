import { Platform, useWindowDimensions } from "react-native";

import { splitLayout, type SplitLayout } from "./split-layout.ts";

/** Whether the window has room for two columns now; it changes with the size of the window and when a phone unfolds. */
export function useSplitLayout(): SplitLayout {
  const { width, height } = useWindowDimensions();
  return splitLayout(width, height, Platform.OS === "ios" && !Platform.isPad);
}
