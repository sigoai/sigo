import type { WorktreeReceipt } from "@sigo/layout/contract";
import type { InboxGroup } from "@sigo/terminals/contract";
import { MoveHorizontal, Pencil, X } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { toast } from "sonner";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  AgentMark,
  InitialTile,
  StatusDot,
  statusLabel,
} from "../../ui/index.ts";
import { m, SlidingThumb, SlidingThumbGroup } from "../../ui/motion/index.ts";
import type { AgentCreateMenuTarget } from "./agent-create-menu.tsx";
import type { CompactWorktreeSpace } from "./compact-worktree.ts";
import { TabBarReveal, useSidebarPhase } from "./desk-shell.tsx";
import { returnFocus } from "./focus-return.ts";
import { usePendingTabId } from "./pending-choice.ts";
import { consumeFocusKey, useShortcut } from "./shortcuts.ts";
import { TabCreateMenu } from "./tab-create-menu.tsx";
import { revealInStrip, useStripEdges } from "./tab-strip.ts";
import { useTabChosen } from "./use-workbench-selection.ts";

// Left half of the DeskShell board title bar (decision 0084): Space breadcrumb (monogram tile and name), then free-standing capsule Tabs
// (agent mark with a status badge, weight 500 for every Tab) and `+`.
// Double-click the name to rename inline; Tabs can be closed, reordered by drag, or adjusted via keyboard from the menu. Callers issue layout intents to persist changes.

export interface WorkbenchTab {
  id: string;
  /** Display name (tabLabel). */
  name: string;
  /** Name stored in layout, empty if unnamed; used as the initial value of the rename input, matching herdr-app. */
  storedName: string;
  status: InboxGroup;
  /** Agent reported by the Tab's lead Pane (e.g. `Claude Code`), or null for plain shells; drives the leading mark. */
  agent: string | null;
}

/** Target currently being renamed: the Space itself, or one of its Tabs. */
type Editing = { kind: "space" } | { kind: "tab"; id: string; version: number | undefined };

function tabButton(tabId: string) {
  const selector = `[data-workbench-tab="${CSS.escape(tabId)}"]`;
  return document.querySelector<HTMLElement>(
    `${selector}:not([data-scene-role="source"] *, [data-scene-role="hidden"] *, [data-layer-hidden] *)`,
  );
}

/** dataTransfer MIME type used while dragging a Tab; only accepts Tabs dragged within this page. */
const TAB_DRAG_TYPE = "application/x-sigo-tab";

export function WorkbenchTabBar({
  space,
  showSpace = false,
  tabs,
  selectedTabId,
  disabled,
  layoutVersion,
  movePreview,
  moveDisabled,
  onSelect,
  onRename,
  onClose,
  onMove,
  onStartMove,
  onNewTab,
  onNewSpace,
  worktrees,
  onWorktreeEntered,
  agents,
  createPending,
}: {
  space: { name: string; target?: { environmentId: string; coreId: string; spaceId: string } };
  /** Show Space tile and name on the left of the tab bar (only when the sidebar is collapsed, decision 0055). */
  showSpace?: boolean;
  tabs: readonly WorkbenchTab[];
  selectedTabId: string | undefined;
  /** Reject new edits while layout has not loaded yet or an update is in flight. */
  disabled: boolean;
  layoutVersion: number | undefined;
  movePreview: { from: number; index: number } | undefined;
  moveDisabled: boolean;
  onSelect: (tabId: string) => void;
  /** Renames the Space when `tabId` is omitted. */
  onRename: (target: { tabId?: string }, name: string) => void;
  onClose: (tabId: string) => void;
  onMove: (tabId: string, index: number) => void;
  onStartMove: (tabId: string) => void;
  onNewTab: () => void;
  onNewSpace: () => void;
  worktrees: CompactWorktreeSpace;
  onWorktreeEntered: (receipt: WorktreeReceipt) => void;
  agents: AgentCreateMenuTarget;
  createPending: boolean;
}) {
  const sidebarPhase = useSidebarPhase();
  // Tab pending a full handoff (ADR-0025 revision): active background follows it on the next frame after click; aria-selected still tracks the committed scene.
  const pendingTabId = usePendingTabId(space.target);
  const [editing, setEditing] = useState<Editing | "invalidated">();
  const [dropTarget, setDropTarget] = useState<string>();
  const stripRef = useRef<HTMLDivElement>(null);
  useStripEdges(stripRef);
  const activeEditing = typeof editing === "object" ? editing : undefined;
  if (
    activeEditing?.kind === "tab" &&
    (activeEditing.version !== layoutVersion || !tabs.some(({ id }) => id === activeEditing.id))
  )
    setEditing("invalidated");
  const reportInvalidated = useEffectEvent(() => {
    toast.error("Layout changed. Reopen tab rename.");
    if (document.activeElement === document.body && selectedTabId)
      returnFocus(tabButton(selectedTabId));
  });
  useLayoutEffect(() => {
    if (editing === "invalidated") reportInvalidated();
  }, [editing]);

  function startRename(id: string) {
    if (disabled || activeEditing || !tabs.some((tab) => tab.id === id)) return false;
    setEditing({ kind: "tab", id, version: layoutVersion });
  }

  useShortcut(
    "rename-tab",
    () => {
      if (!selectedTabId) return false;
      return startRename(selectedTabId);
    },
    {
      available: !disabled && !activeEditing && !!selectedTabId,
      target: JSON.stringify([space.target, selectedTabId, layoutVersion]),
    },
  );
  useShortcut(
    "close-tab",
    () => {
      if (!selectedTabId) return false;
      onClose(selectedTabId);
    },
    { available: !disabled && !!selectedTabId },
  );

  function finishEditing(tabId: string | undefined, restore: boolean) {
    setEditing(undefined);
    if (restore && tabId)
      requestAnimationFrame(() => {
        if (document.activeElement === document.body)
          tabButton(tabId)?.focus({ preventScroll: true });
      });
  }

  function rename(target: { tabId?: string }, current: string, name: string, restore: boolean) {
    finishEditing(target.tabId, restore);
    const next = name.trim();
    // Clearing the name restores auto-naming (SIGO-197): still persist the empty string rather than treating it as unchanged.
    if (next !== current) onRename(target, next);
  }

  const displayTabs = [...tabs];
  if (movePreview) {
    const [item] = displayTabs.splice(movePreview.from, 1);
    if (item) displayTabs.splice(movePreview.index, 0, item);
  }

  function drop(event: DragEvent, index: number) {
    const tabId = event.dataTransfer.getData(TAB_DRAG_TYPE);
    setDropTarget(undefined);
    if (!tabId || disabled) return;
    event.preventDefault();
    const from = tabs.findIndex(({ id }) => id === tabId);
    if (from >= 0 && from !== index) onMove(tabId, index);
  }

  const renderSpace = showSpace || sidebarPhase === "expanding";
  const spaceExiting = !showSpace && sidebarPhase === "expanding";

  return (
    <>
      {renderSpace && (
        <TabBarReveal exiting={spaceExiting}>
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <span
                data-slot="space-breadcrumb"
                className="flex flex-none items-center gap-2 pr-2 pl-1 text-body-lg font-semibold text-fg"
              >
                <InitialTile name={space.name} size="sm" />
                {activeEditing?.kind === "space" ? (
                  <RenameField
                    label="Space name"
                    value={space.name}
                    onDone={(name, restore) => rename({}, space.name, name, restore)}
                    onCancel={() => setEditing(undefined)}
                  />
                ) : (
                  <span
                    title="Double-click to rename Space"
                    onDoubleClick={() => !disabled && setEditing({ kind: "space" })}
                  >
                    {space.name}
                  </span>
                )}
              </span>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem disabled={disabled} onSelect={() => setEditing({ kind: "space" })}>
                <Pencil aria-hidden="true" />
                Rename Space
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        </TabBarReveal>
      )}
      <SlidingThumbGroup>
        <m.div
          ref={stripRef}
          layoutScroll
          role="tablist"
          aria-label={`${space.name} tabs`}
          className="tab-strip relative isolate flex h-8 min-w-0 items-center gap-0.5 overflow-x-auto"
        >
          {displayTabs.map((tab, index) =>
            activeEditing?.kind === "tab" && activeEditing.id === tab.id ? (
              <RenameField
                key={tab.id}
                label="Tab name"
                value={tab.storedName}
                onDone={(name, restore) => rename({ tabId: tab.id }, tab.storedName, name, restore)}
                onCancel={(restore) => finishEditing(tab.id, restore)}
              />
            ) : (
              <TabMenu
                key={tab.id}
                disabled={disabled}
                moveDisabled={moveDisabled}
                onRename={() => startRename(tab.id)}
                onStartMove={() => onStartMove(tab.id)}
                onClose={() => onClose(tab.id)}
              >
                <WorkbenchTabButton
                  tab={tab}
                  index={index}
                  space={space.target}
                  committed={tab.id === selectedTabId}
                  pendingTabId={pendingTabId}
                  dropTarget={dropTarget === tab.id}
                  draggable={!disabled}
                  onClick={() => onSelect(tab.id)}
                  onDoubleClick={() => startRename(tab.id)}
                  onAuxClose={() => {
                    if (!disabled) onClose(tab.id);
                  }}
                  onDragOverTab={() => setDropTarget(tab.id)}
                  onDragDone={() => setDropTarget(undefined)}
                  onDrop={(event) => drop(event, index)}
                  onClose={disabled ? undefined : () => onClose(tab.id)}
                />
              </TabMenu>
            ),
          )}
        </m.div>
      </SlidingThumbGroup>
      <TabCreateMenu
        disabled={disabled || createPending}
        onTerminal={onNewTab}
        onNewSpace={onNewSpace}
        worktrees={worktrees}
        onWorktreeEntered={onWorktreeEntered}
        agents={agents}
      />
    </>
  );
}

/**
 * Single Tab button. Active background subscribes only to itself (SIGO-290): local in-place switches are driven by the window selection store
 * so switching Tabs only re-renders the outgoing and incoming buttons; pending handoffs follow the pending Tab; otherwise tracks the committed selection.
 * Refs and pointer/context-menu handlers injected via Slot by the outer `ContextMenuTrigger asChild` still land on the button (`trigger`).
 */
function WorkbenchTabButton({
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

function TabMenu({
  disabled,
  moveDisabled,
  onRename,
  onStartMove,
  onClose,
  children,
}: {
  disabled: boolean;
  moveDisabled: boolean;
  onRename: () => void;
  onStartMove: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem disabled={disabled} onSelect={onRename}>
          <Pencil aria-hidden="true" />
          Rename tab
        </ContextMenuItem>
        <ContextMenuItem disabled={moveDisabled} onSelect={onStartMove}>
          <MoveHorizontal aria-hidden="true" />
          Move tab
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" disabled={disabled} onSelect={onClose}>
          <X aria-hidden="true" />
          Close tab (keep running)
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** Inline rename: Enter or blur commits, Esc cancels; Enter during IME composition does not commit. */
function RenameField({
  label,
  value,
  onDone,
  onCancel,
}: {
  label: string;
  value: string;
  onDone: (name: string, restore: boolean) => void;
  onCancel: (restore: boolean) => void;
}) {
  // After committing on Enter the input unmounts and the browser fires a trailing blur; honor only the first settlement.
  const settled = useRef(false);
  const composing = useRef(false);
  function finish(apply: boolean, name: string, restore: boolean) {
    if (settled.current) return;
    settled.current = true;
    if (apply) onDone(name, restore);
    else onCancel(restore);
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (composing.current || (event.key !== "Enter" && event.key !== "Escape")) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!consumeFocusKey(event.nativeEvent)) return;
    event.stopPropagation();
    finish(event.key === "Enter", event.currentTarget.value, true);
  }
  return (
    <input
      aria-label={label}
      defaultValue={value}
      maxLength={100}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={onKeyDown}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
      }}
      onBlur={(event) => finish(!composing.current, event.currentTarget.value, false)}
      className="h-7 w-40 flex-none rounded-capsule border border-line-well-focus bg-fill-regular px-2 font-medium text-fg outline-none"
    />
  );
}
