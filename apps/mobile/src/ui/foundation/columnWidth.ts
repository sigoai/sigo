import { createContext, use } from "react";
import { useWindowDimensions } from "react-native";

/** How wide the column of a page is, where a list stands beside it. The shell gives it: `<COLUMN_WIDTH value={…}>`. */
export const COLUMN_WIDTH = createContext<number | undefined>(undefined);

/** For what cannot measure its own room, such as a view in the system's bar. */
export function useColumnWidth(): number {
  const window = useWindowDimensions().width;
  return use(COLUMN_WIDTH) ?? window;
}
