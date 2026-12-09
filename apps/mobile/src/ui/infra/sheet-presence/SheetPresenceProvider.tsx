import { useState, type ReactNode } from "react";

import { createSheetPresence, SheetPresenceContext } from "./sheetPresence.ts";

export function SheetPresenceProvider({ children }: { readonly children: ReactNode }) {
  const [scope] = useState(createSheetPresence);
  return <SheetPresenceContext value={scope}>{children}</SheetPresenceContext>;
}
