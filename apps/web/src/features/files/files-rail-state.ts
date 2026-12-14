import { useRightRailOpen } from "../workbench/right-rail-state.ts";

export function useFilesRailOpen() {
  return useRightRailOpen("files");
}
