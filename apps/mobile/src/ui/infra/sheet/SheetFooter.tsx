import { useLayoutEffect, type ReactNode } from "react";

import { useSheetScope } from "./sheetScope.ts";

/** Pins content to the bottom of a native sheet and above the keyboard. */
export function SheetFooter({ children }: { readonly children: ReactNode }) {
  const publish = useSheetScope()?.publishFooter;
  useLayoutEffect(() => publish?.(children), [publish, children]);
  return publish === undefined ? children : null;
}
