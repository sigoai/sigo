import { Direction } from "radix-ui";
import * as React from "react";

/**
 * Reads and provides Radix text direction context. Sigo does not ship RTL layouts yet,
 * but shared primitives (sliders, menus, direction-aware overlays) need an explicit `dir`
 * instead of scattering it across call sites.
 */
function DirectionProvider({
  dir,
  direction,
  children,
}: React.ComponentProps<typeof Direction.DirectionProvider> & {
  direction?: React.ComponentProps<typeof Direction.DirectionProvider>["dir"];
}) {
  return (
    <Direction.DirectionProvider dir={direction ?? dir}>{children}</Direction.DirectionProvider>
  );
}

const useDirection = Direction.useDirection;

export { DirectionProvider, useDirection };
