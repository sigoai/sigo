import { signal } from "nsh";

import { toast } from "../../ui/index.ts";
import type { PaneDragPayload, ResolvedDropZone } from "./pane-drag-model.ts";

/** The pane being dragged, shared by its title row and the highlight layer in `SplitTree`. */
export const activePaneDrag = signal<PaneDragPayload | null>(null);
export const activeStageDropZone = signal<ResolvedDropZone | null>(null);

export function beginPaneDragSession(payload: PaneDragPayload): void {
  const current = activePaneDrag();
  if (
    current &&
    current.paneId === payload.paneId &&
    current.layoutVersion === payload.layoutVersion
  ) {
    return;
  }
  activePaneDrag.set(payload);
  activeStageDropZone.set(null);
}

export function clearPaneDragSession(): void {
  activePaneDrag.set(null);
  activeStageDropZone.set(null);
}

/**
 * Cancels an active drag if a remote layout edit bumped `currentVersion` during the drag, and
 * surfaces a non-blocking toast notice (`SIGO-1110`, Decision 0082).
 */
export function cancelPaneDragIfVersionChanged(currentVersion: number): boolean {
  const drag = activePaneDrag();
  if (!drag) return false;
  if (drag.layoutVersion === currentVersion) return false;
  clearPaneDragSession();
  toast({
    tone: "attention",
    title: "Pane move cancelled",
    description: "The layout changed remotely while dragging. Try again.",
  });
  return true;
}
