import type { WorktreeReceipt } from "@sigo/layout/contract";
import type { InboxGroup } from "@sigo/terminals/contract";
import { Pencil } from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../../ui/index.ts";
import { m, SlidingThumbGroup } from "../../ui/motion/index.ts";
import type { AgentCreateMenuTarget } from "./agent-create-menu.tsx";
import type { CompactWorktreeSpace } from "./compact-worktree.ts";
import { TabBarReveal, useSidebarPhase } from "./desk-shell.tsx";
import { returnFocus } from "./focus-return.ts";
import { usePendingTabId } from "./pending-choice.ts";
import { useShortcut } from "./shortcuts.ts";
import { SpaceFolder } from "./sidebar-space-row.tsx";
import { TabCreateMenu } from "./tab-create-menu.tsx";
import { useStripEdges } from "./tab-strip.ts";
import { RenameField } from "./workbench-rename-field.tsx";
import { TAB_DRAG_TYPE, WorkbenchTabButton } from "./workbench-tab-button.tsx";
import { TabMenu } from "./workbench-tab-menu.tsx";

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
                <SpaceFolder />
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
        onNewSpace={onNewSpace}
        worktrees={worktrees}
        onWorktreeEntered={onWorktreeEntered}
        agents={agents}
      />
    </>
  );
}
