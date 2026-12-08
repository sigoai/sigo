// Global drawer left-edge gesture gate: Sigo has no drawer yet, so both platforms pass children through as-is.
// Native recognizers (iOS edge-start pan / Android parent interception) require a native module and will replace this when wired.
import type { DrawerEdgeHostProps } from "./drawerEdgeHostProps.ts";

export function DrawerEdgeHost({ children }: DrawerEdgeHostProps) {
  return children;
}
