import { signal } from "nsh";

import { toast } from "../../ui/index.ts";
import {
  type PaneDragPayload,
  type ResolvedDropZone,
  type TabBarDropRects,
} from "./pane-drag-model.ts";

export type TabBarDropHighlight =
  | { readonly kind: "tab"; readonly tabId: string }
  | { readonly kind: "newTab" }
  | null;

type TabBarMeasurer = () => Promise<TabBarDropRects | null>;

/**
 * Window-scoped reactive store coordinating active pane drag state between `PaneChromeHeader`,
 * `SplitTree` (single highlight layer), and `TabBar` (one-shot cached drop rects).
 */
export const activePaneDrag = signal<PaneDragPayload | null>(null);
export const activeStageDropZone = signal<ResolvedDropZone | null>(null);
export const activeTabDropHighlight = signal<TabBarDropHighlight>(null);
export const cachedTabBarDropRects = signal<TabBarDropRects | null>(null);

let registeredTabBarMeasurer: TabBarMeasurer | null = null;
let measureEpoch = 0;

export function registerTabBarDropMeasurer(measurer: TabBarMeasurer | null): () => void {
  registeredTabBarMeasurer = measurer;
  return () => {
    if (registeredTabBarMeasurer === measurer) {
      registeredTabBarMeasurer = null;
    }
  };
}

/**
 * Starts a pane drag session and triggers a single one-shot measurement of TabBar tab capsules and
 * blank area rectangles (`SIGO-1110`).
 */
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
  activeTabDropHighlight.set(null);
  cachedTabBarDropRects.set(null);

  const measurer = registeredTabBarMeasurer;
  if (measurer) {
    const epoch = ++measureEpoch;
    void measurer()
      .then((rects) => {
        if (epoch === measureEpoch && activePaneDrag()?.paneId === payload.paneId) {
          cachedTabBarDropRects.set(rects);
        }
      })
      .catch(() => {
        // Non-fatal in headless fixtures where measure() is unavailable.
      });
  }
}

export function clearPaneDragSession(): void {
  measureEpoch += 1;
  activePaneDrag.set(null);
  activeStageDropZone.set(null);
  activeTabDropHighlight.set(null);
  cachedTabBarDropRects.set(null);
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
