// Anchor for the screen's primary scroll container: Berth's iOS implementation depended on its own native-stack module;
// Sigo does not have that module, so both platforms render children as-is. Add native registration only in `.ios.tsx` once integrated; callers stay unchanged.
import type { ReactNode } from "react";

export function ContentScrollAnchor({ children }: { readonly children: ReactNode }) {
  return children;
}
