import { useStore } from "@sigo/state/react";

import { rememberFilesRailOpen } from "../workbench/chrome-preferences.ts";
import { useWorkbenchStores } from "../workbench/workbench-stores.tsx";

export function useFilesRailOpen() {
  const { chromeStore } = useWorkbenchStores();
  const open = useStore(chromeStore, ({ filesOpen }) => filesOpen);
  function setOpen(next: boolean) {
    chromeStore.setState({ filesOpen: next });
    rememberFilesRailOpen(next);
  }
  return { open, setOpen, toggle: () => setOpen(!chromeStore.getState().filesOpen) };
}
