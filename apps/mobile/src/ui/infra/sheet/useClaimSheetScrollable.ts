// Shared claim wiring for `SheetScrollView` / `SheetFlashList`: claims the instance as the native sheet's scrollable while mounted (and active).
import { useLayoutEffect, useRef } from "react";

import { useSheetScope, type SheetScrollable } from "./sheetScope.ts";

export function useClaimSheetScrollable<T extends SheetScrollable>(active: boolean) {
  const ref = useRef<T | null>(null);
  const claim = useSheetScope()?.claimScrollable;
  useLayoutEffect(() => {
    const instance = ref.current;
    if (claim === undefined || !active || instance === null) return;
    return claim(instance);
  }, [claim, active]);
  return ref;
}
