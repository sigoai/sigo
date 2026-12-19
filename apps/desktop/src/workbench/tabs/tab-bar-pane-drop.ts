import type { ViewRef } from "nsh";
import { SigoLayout } from "sigo-native";

import { toast } from "../../ui/index.ts";
import {
  type CachedTabRect,
  type PaneDragPayload,
  type TabBarDropRects,
} from "../drag/index.ts";
import { isRemoteVersionConflict } from "./tab-bar-model.ts";

/**
 * Measures the TabBar container and each mounted `TabCapsule` once when a pane drag starts
 * (`SIGO-1110`), caching rectangles for the duration of the drag.
 */
export async function measureTabBarDropRects(
  barEl: ViewRef | null,
  tabCapsuleRefs: ReadonlyMap<string, ViewRef>,
): Promise<TabBarDropRects | null> {
  if (!barEl) return null;
  try {
    const barMeasured = await barEl.measure();
    if (!barMeasured) return null;
    const cachedTabs: CachedTabRect[] = [];
    for (const [id, ref] of tabCapsuleRefs.entries()) {
      try {
        const m = await ref.measure();
        if (!m) continue;
        cachedTabs.push({
          tabId: id,
          rect: {
            x: m.pagePosition.x,
            y: m.pagePosition.y,
            width: m.bounds.size.width,
            height: m.bounds.size.height,
          },
        });
      } catch {
        // Skip unmounted tab capsule refs.
      }
    }
    return {
      barRect: {
        x: barMeasured.pagePosition.x,
        y: barMeasured.pagePosition.y,
        width: barMeasured.bounds.size.width,
        height: barMeasured.bounds.size.height,
      },
      tabs: cachedTabs,
    };
  } catch {
    return null;
  }
}

export function dispatchMovePaneToTab(
  payload: PaneDragPayload,
  fallbackSpaceId: string,
  targetTabId: string,
): void {
  void SigoLayout.dispatch(
    JSON.stringify({
      type: "movePaneToTab",
      spaceId: payload.spaceId || fallbackSpaceId || undefined,
      sourceTabId: payload.tabId || undefined,
      paneId: payload.paneId,
      targetTabId,
      expectedVersion: payload.layoutVersion,
    }),
  ).catch((error: unknown) => {
    if (isRemoteVersionConflict(error)) {
      toast({
        tone: "attention",
        title: "Pane move cancelled",
        description: "The layout changed remotely while dragging. Try again.",
      });
    }
  });
}

export function dispatchDetachPaneToNewTab(
  payload: PaneDragPayload,
  fallbackSpaceId: string,
): void {
  void SigoLayout.dispatch(
    JSON.stringify({
      type: "detachPaneToNewTab",
      spaceId: payload.spaceId || fallbackSpaceId || undefined,
      sourceTabId: payload.tabId || undefined,
      paneId: payload.paneId,
      expectedVersion: payload.layoutVersion,
    }),
  ).catch((error: unknown) => {
    if (isRemoteVersionConflict(error)) {
      toast({
        tone: "attention",
        title: "Pane move cancelled",
        description: "The layout changed remotely while dragging. Try again.",
      });
    }
  });
}
