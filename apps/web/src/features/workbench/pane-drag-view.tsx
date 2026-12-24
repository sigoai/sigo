import { useStore } from "@sigo/state/react";
import type { PaneDropTarget } from "@sigo/terminal-engine/bindings";
import { ArrowLeftRight } from "lucide-react";

import { AgentMark } from "../../ui/index.ts";
import type { PaneDragging } from "./pane-drag.ts";

/** What a drop does, as Desktop says it. */
function dropLabel({ kind, zone }: PaneDropTarget): string {
  if (kind === "outer") {
    const row = zone === "top" || zone === "bottom";
    const side = {
      left: "on the left of",
      right: "on the right of",
      top: "above",
      bottom: "below",
    };
    if (zone === "center") return "";
    return `Drop as a full-${row ? "width row" : "height column"} ${side[zone]} the layout`;
  }
  return {
    left: "Drop to the left of this pane",
    right: "Drop to the right of this pane",
    top: "Drop above this pane",
    bottom: "Drop below this pane",
    center: "Swap with this pane",
  }[zone];
}

/** Where the dragged pane lands in its tab (PaneCard board, `drag=drop*`). */
export function PaneDropZone({ dragging, tabId }: { dragging: PaneDragging; tabId: string }) {
  const drop = useStore(dragging.store, ({ drag }) =>
    drag?.pane.place.tabId === tabId && drag.target?.kind === "stage"
      ? drag.target.drop
      : undefined,
  );
  if (!drop) return null;
  const { x, y, width, height } = drop.highlightRect;
  return (
    <div
      role="region"
      aria-label={dropLabel(drop.target)}
      className="pane-drop-zone"
      data-outer={drop.target.kind === "outer" ? "" : undefined}
      style={{ left: x, top: y, width, height }}
    >
      {drop.target.kind === "pane" && drop.target.zone === "center" && (
        <ArrowLeftRight aria-hidden="true" className="size-7 text-accent" />
      )}
    </div>
  );
}

/** The name that follows the pointer (PaneCard board, `drag=ghost`). */
export function PaneDragGhost({ dragging }: { dragging: PaneDragging }) {
  const drag = useStore(dragging.store, (state) => state.drag);
  if (!drag) return null;
  const { pane, at } = drag;
  return (
    <div
      aria-hidden="true"
      className="pane-drag-ghost"
      style={{ transform: `translate(${at.x + 12}px, ${at.y + 12}px)` }}
    >
      <AgentMark agent={pane.agent} fallback="shell" size="sm" />
      <span className="truncate">{pane.title}</span>
    </div>
  );
}
