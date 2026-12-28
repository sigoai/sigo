import { useEffect, useEffectEvent } from "react";

import { useSheetScope } from "./sheetScope.ts";

/**
 * Opens a sheet of two heights to its full one, for content that does not fit in the half. It happens once: the person
 * can pull the sheet down again. Outside of such a sheet it does nothing.
 */
export function useExpandSheet(): void {
  const scope = useSheetScope();
  const expand = useEffectEvent(() => scope?.expand());
  useEffect(() => expand(), []);
}
