import type { AgentPreset } from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import { ChevronDown, Plus, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import {
  AgentMark,
  cn,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  StatusDot,
  statusLabel,
} from "../../ui/index.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import { AgentMenu, type ScratchEntry } from "./agent-menu.tsx";
import type { PaneDragging } from "./pane-drag.ts";
import { splitTabs, TAB_MAX_WIDTH, TAB_MIN_WIDTH, type TabItem } from "./tab-strip-model.ts";
import { useTabDrag, type TabDrop } from "./use-tab-drag.ts";

export interface TabStripActions {
  /** Also for the tab in front: that leaves what lies over its panes. */
  readonly select: (tabId: string) => void;
  readonly create: (run: "shell" | AgentPreset) => void;
  readonly close: (tabId: string) => void;
  readonly rename: (tabId: string, name: string) => void;
  readonly move: (tabId: string, index: number) => void;
}

export const tabDomId = (tabId: string) => `layout-tab-${tabId}`;
export const tabPanelDomId = (tabId: string) => `layout-tab-panel-${tabId}`;

/** The name keeps its place, and the field opens over it (decision 0144). */
function RenameField({ name, onDone }: { name: string; onDone: (name?: string) => void }) {
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => field.current?.select(), []);
  return (
    <input
      ref={field}
      aria-label="Rename"
      defaultValue={name}
      onBlur={({ currentTarget }) => onDone(currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        // The input method owns the Enter that chooses a candidate.
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") onDone(event.currentTarget.value);
        if (event.key === "Escape") onDone();
      }}
      className="absolute inset-y-0.5 right-1 left-6.5 z-1 min-w-0 rounded-inner border border-line-well-focus bg-surface-ground px-0.75 text-body-sm font-medium text-fg outline-none"
    />
  );
}

/** Where a dragged tab, or the new tab of a dragged pane, goes. */
function DropLine({ side }: { side: TabDrop["side"] }) {
  return (
    <span
      aria-hidden="true"
      data-slot="tab-drop-line"
      className={cn(
        "pointer-events-none absolute inset-y-0 z-1 w-0.5 rounded-capsule bg-accent",
        side === "before" ? "-left-0.5" : "-right-0.5",
      )}
    />
  );
}

function StripTab({
  tab,
  index,
  count,
  crowded,
  dragged,
  drop,
  takesPane,
  onPress,
  actions,
}: {
  tab: TabItem;
  /** Its place among all tabs of the Space, also the ones out of view. */
  index: number;
  count: number;
  crowded: boolean;
  /** This tab is on its way to another place. */
  dragged: boolean;
  /** The side where a dragged tab goes. */
  drop: TabDrop["side"] | undefined;
  /** A dragged pane goes into this tab. */
  takesPane: boolean;
  onPress: (event: PointerEvent<HTMLElement>) => void;
  actions: TabStripActions;
}) {
  const [renaming, setRenaming] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const { tabId, title, front, mark } = tab;
  const move = (label: string, to: number) => (
    <ContextMenuItem disabled={to === index} onSelect={() => actions.move(tabId, to)}>
      {label}
    </ContextMenuItem>
  );
  function renamed(name?: string) {
    setRenaming(false);
    const next = name?.trim();
    if (next && next !== (tab.name ?? title)) actions.rename(tabId, next);
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          role="presentation"
          data-slot="layout-tab"
          data-tab-id={tabId}
          className={cn("group relative min-w-0 shrink touch-none", dragged && "opacity-55")}
          style={{ maxWidth: TAB_MAX_WIDTH, minWidth: crowded || renaming ? TAB_MIN_WIDTH : 0 }}
          onPointerDown={(event) => {
            const onName = event.target instanceof Element && event.target.closest('[role="tab"]');
            if (event.button === 0 && onName && !renaming) onPress(event);
          }}
          onAuxClick={({ button: pressed }) => pressed === 1 && actions.close(tabId)}
          onDoubleClick={() => setRenaming(true)}
        >
          <button
            ref={button}
            type="button"
            role="tab"
            id={tabDomId(tabId)}
            aria-selected={front}
            aria-controls={front ? tabPanelDomId(tabId) : undefined}
            tabIndex={front ? 0 : -1}
            title={title}
            onClick={() => actions.select(tabId)}
            onKeyDown={(event) => {
              if (event.key === "Delete") actions.close(tabId);
              if (event.key === "F2") setRenaming(true);
            }}
            className={cn(
              "flex h-6.5 w-full cursor-pointer items-center gap-1.75 rounded-row border pr-7 pl-2.5 text-body-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
              front
                ? "border-line bg-surface-pane text-fg"
                : "border-transparent bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg",
              takesPane && "border-accent bg-accent-dim text-fg",
            )}
          >
            <AgentMark agent={tab.agent} fallback="shell" size="sm" />
            <span className={cn("min-w-0 truncate", renaming && "opacity-0")}>{title}</span>
            {mark && !renaming && (
              <>
                <span className="sr-only">, {statusLabel(mark).toLowerCase()}</span>
                {/* Behind, it has the place of the close button, so a tab is as wide as in front. */}
                <StatusDot
                  status={mark}
                  spin
                  className={cn(
                    front
                      ? "ms-auto"
                      : "absolute top-1 right-1.25 group-focus-within:opacity-0 group-hover:opacity-0",
                  )}
                />
              </>
            )}
          </button>
          {!renaming && (
            <button
              type="button"
              aria-label={`Close ${title}`}
              title="Close"
              tabIndex={front ? 0 : -1}
              onClick={() => actions.close(tabId)}
              className={cn(
                "absolute top-0.75 right-0.75 grid size-5 cursor-pointer place-items-center rounded-inner border-0 bg-transparent text-fg-subtle outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus",
                !front && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
              )}
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          )}
          {drop && <DropLine side={drop} />}
          {renaming && <RenameField name={tab.name ?? title} onDone={renamed} />}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        onCloseAutoFocus={(event) => {
          // The rename field has the focus already.
          if (renaming) event.preventDefault();
        }}
      >
        <ContextMenuItem onSelect={() => setRenaming(true)}>Rename</ContextMenuItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={count < 2}>Move</ContextMenuSubTrigger>
          <ContextMenuSubContent>
            {move("Left", Math.max(0, index - 1))}
            {move("Right", Math.min(count - 1, index + 1))}
            <ContextMenuSeparator />
            {move("To the start", 0)}
            {move("To the end", count - 1)}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => actions.close(tabId)}>Close</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  // Before the first layout nobody knows the room.
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY);
  useLayoutEffect(() => {
    if (!ref.current) return undefined;
    const observer = new ResizeObserver(([entry]) => entry && setWidth(entry.contentRect.width));
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

/** Left and Right, Home and End go through the tabs in view, as in every tab list. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')];
  const at = tabs.findIndex((tab) => tab === event.target);
  if (at < 0) return;
  const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: tabs.length - 1 }[event.key];
  if (to === undefined) return;
  event.preventDefault();
  tabs.at(to % tabs.length)?.focus();
}

/** The tabs of the Space in front (DeskShell board, rule M16). One tab is one page of panes. */
export function TabStrip({
  spaceName,
  tabs,
  creating,
  coreId,
  dragging,
  scratch,
  actions,
}: {
  spaceName: string;
  tabs: readonly TabItem[];
  creating: boolean;
  coreId: string;
  /** A pane may go into another tab, or into a new one. */
  dragging: PaneDragging;
  scratch: ScratchEntry;
  actions: TabStripActions;
}) {
  const { ref, width } = useWidth();
  const { shown, hidden } = splitTabs(tabs, width);
  const { dragged, drop, press } = useTabDrag(tabs, actions.move);
  const paneTarget = useStore(dragging.store, ({ drag }) => {
    if (drag?.target?.kind === "tab") return drag.target.tabId;
    return drag?.target?.kind === "new-tab" ? null : undefined;
  });
  return (
    <div
      data-slot="tab-strip"
      className="flex h-11 flex-none items-center px-2 in-data-[sidebar=folded]:pr-11 in-data-[sidebar=folded]:pl-11 in-data-[sidebar=over]:pr-11 in-data-[sidebar=over]:pl-11"
    >
      <div ref={ref} className="flex min-w-0 flex-1 items-center gap-1">
        <div
          role="tablist"
          aria-label={`Tabs of ${spaceName}`}
          onKeyDown={moveFocus}
          className="relative flex min-w-0 shrink items-center gap-0.5"
        >
          {shown.map((tab) => (
            <StripTab
              key={tab.tabId}
              tab={tab}
              index={tabs.indexOf(tab)}
              count={tabs.length}
              crowded={tabs.length > 3}
              dragged={tab.tabId === dragged}
              drop={tab.tabId === drop?.tabId ? drop.side : undefined}
              takesPane={tab.tabId === paneTarget}
              onPress={(event) => press(event, tab.tabId)}
              actions={actions}
            />
          ))}
          {paneTarget === null && <DropLine side="after" />}
        </div>
        {hidden.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`${hidden.length} more ${hidden.length === 1 ? "tab" : "tabs"}`}
              className="flex h-7 flex-none cursor-pointer items-center gap-1.25 rounded-row border-0 bg-transparent px-2 text-label font-medium text-fg-muted tabular-nums outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              {hidden.length}
              <ChevronDown aria-hidden="true" className="size-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {hidden.map((tab) => (
                <DropdownMenuItem key={tab.tabId} onSelect={() => actions.select(tab.tabId)}>
                  <AgentMark agent={tab.agent} fallback="shell" size="sm" />
                  <span className="truncate">{tab.title}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <button
          type="button"
          aria-label={`New terminal in ${spaceName}`}
          title="New terminal"
          disabled={creating}
          onClick={() => actions.create("shell")}
          className={iconButtonClass}
        >
          <Plus aria-hidden="true" className="size-4" />
        </button>
        <AgentMenu coreId={coreId} disabled={creating} scratch={scratch} onStart={actions.create} />
      </div>
    </div>
  );
}
