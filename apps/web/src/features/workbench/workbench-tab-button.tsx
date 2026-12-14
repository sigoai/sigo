import { X } from "lucide-react";
import { useEffect, useRef, type ComponentProps, type DragEvent, type MouseEvent } from "react";

import { AgentMark, StatusDot, statusLabel } from "../../ui/index.ts";
import { SlidingThumb } from "../../ui/motion/index.ts";
import { revealInStrip } from "./tab-strip.ts";
import { useTabChosen } from "./use-workbench-selection.ts";
import type { WorkbenchTab } from "./workbench-tabs.tsx";

// Single Tab button (decision 0084): the leading agent mark, status badge, and the close affordance on the selected Tab.

/** dataTransfer MIME type used while dragging a Tab; only accepts Tabs dragged within this page. */
export const TAB_DRAG_TYPE = "application/x-sigo-tab";

/**
 * Single Tab button. Active background subscribes only to itself (SIGO-290): local in-place switches are driven by the window selection store
 * so switching Tabs only re-renders the outgoing and incoming buttons; pending handoffs follow the pending Tab; otherwise tracks the committed selection.
 * Refs and pointer/context-menu handlers injected via Slot by the outer `ContextMenuTrigger asChild` still land on the button (`trigger`).
 */
export function WorkbenchTabButton({
  tab,
  index,
  space,
  committed,
  pendingTabId,
  dropTarget,
  draggable,
  onClick,
  onDoubleClick,
  onAuxClose,
  onDragOverTab,
  onDragDone,
  onDrop,
  onClose,
  ...trigger
}: Omit<ComponentProps<"button">, "onClick" | "onDoubleClick" | "onDrop" | "draggable"> & {
  tab: WorkbenchTab;
  index: number;
  space: { environmentId: string; coreId: string; spaceId: string } | undefined;
  committed: boolean;
  /** Tab pending a full handoff (present only when switching Tabs within the same Space). */
  pendingTabId: string | undefined;
  dropTarget: boolean;
  draggable: boolean;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick: () => void;
  onAuxClose: () => void;
  onDragOverTab: () => void;
  onDragDone: () => void;
  onDrop: (event: DragEvent) => void;
  /** Close button on the selected Tab; omitted while the layout is read-only. */
  onClose: (() => void) | undefined;
}) {
  const chosen = useTabChosen(space, tab.id, committed);
  const selected = pendingTabId === undefined ? chosen : pendingTabId === tab.id;
  const badge = tab.status === "attention" || tab.status === "active";
  // Close shows on the selected Tab only, in space the Tab already reserves, so hovering never changes any Tab's width (decision 0084).
  const closable = selected && onClose !== undefined;
  const itemRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (selected && itemRef.current) revealInStrip(itemRef.current);
  }, [selected]);
  return (
    <span ref={itemRef} role="presentation" className="tab-strip-item relative flex items-center">
      <button
        {...trigger}
        type="button"
        role="tab"
        data-workbench-tab={tab.id}
        aria-selected={committed}
        data-selected={selected || undefined}
        data-status={tab.status}
        data-drop-target={dropTarget || undefined}
        data-closable={closable || undefined}
        title={`${tab.name} · ${statusLabel(tab.status)}`}
        draggable={draggable}
        className="relative flex h-8 max-w-55 min-w-0 cursor-pointer items-center rounded-capsule border-0 bg-transparent pr-3 pl-2.5 text-body font-medium text-fg-muted hover:bg-fill-hover hover:text-fg data-closable:pr-8 data-drop-target:ring-1 data-drop-target:ring-line-focus data-selected:text-fg data-selected:hover:bg-transparent"
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        // Middle mouse button press triggers browser auto-scroll, so prevent it on mousedown and close the Tab on release (auxclick).
        onMouseDown={(event) => event.button === 1 && event.preventDefault()}
        onAuxClick={(event) => {
          if (event.button !== 1) return;
          event.preventDefault();
          onAuxClose();
        }}
        onDragStart={(event) => {
          event.dataTransfer.setData(TAB_DRAG_TYPE, tab.id);
          event.dataTransfer.effectAllowed = "move";
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes(TAB_DRAG_TYPE)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          onDragOverTab();
        }}
        onDragLeave={onDragDone}
        onDragEnd={onDragDone}
        onDrop={onDrop}
      >
        {selected && (
          <SlidingThumb
            layoutDependency={index}
            className="ring-hairline bg-surface-popover shadow-rest ring-line-hair"
          />
        )}
        <span className="relative z-10 flex min-w-0 items-center gap-2">
          <span className="relative flex flex-none">
            <AgentMark agent={tab.agent} fallback="shell" aria-hidden="true" />
            {badge && (
              <StatusDot
                status={tab.status}
                variant="dot"
                className={`absolute -right-0.5 -bottom-0.5 size-1.75 ring-2 ${selected ? "ring-surface-popover" : "ring-surface-ground"}`}
              />
            )}
          </span>
          <span className="truncate">{tab.name}</span>
        </span>
      </button>
      {closable && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Close ${tab.name}`}
          title="Close tab (keep running)"
          className="absolute right-2 z-10 grid size-4.5 cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle hover:bg-fill-hover hover:text-fg"
          onClick={onClose}
        >
          <X aria-hidden="true" className="size-3" />
        </button>
      )}
    </span>
  );
}
