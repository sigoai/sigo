// Shared contract for the drawer left-edge gesture gate. Sigo has no native drawer or edge recognizer yet, so both platforms pass through;
// once wired, only native implementations consume `onEdgePan` while keeping this signature unchanged.
import type { ReactNode } from "react";

export type DrawerEdgePanState = "began" | "changed" | "ended" | "cancelled";

export interface DrawerEdgePanEvent {
  readonly state: DrawerEdgePanState;
  readonly translationX: number;
  readonly velocityX: number;
}

export type DrawerEdgeKind = "edgeStartPan" | "screenEdge";

export interface DrawerEdgeHostProps {
  readonly enabled: boolean;
  readonly kind?: DrawerEdgeKind;
  readonly onEdgePan: (event: DrawerEdgePanEvent) => void;
  readonly children: ReactNode;
}
