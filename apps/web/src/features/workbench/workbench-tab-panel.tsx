import type { RepositoryProjection } from "@sigo/environment/contract";
import {
  isFilePane,
  isTerminalPane,
  type LayoutNode,
  type MovePaneTarget,
  type RenamePaneIntent,
} from "@sigo/layout/contract";
import type { ControlHolder, TerminalDirectory } from "@sigo/terminals/contract";
import { memo, use, useLayoutEffect, useRef } from "react";

import { FilePaneCard, UnknownPaneCard } from "../files/file-pane-card.tsx";
import { FilePaneHeaderIcon } from "../files/file-pane-menu.tsx";
import { filePathBasename } from "../files/file-pane-requests.ts";
import { tabKey, type CanvasStage } from "./canvas-stage.ts";
import {
  findPane,
  focusedDivider,
  LayoutTree,
  type DividerTarget,
  type SplitPreview,
  type SplitResize,
} from "./layout-tree.tsx";
import { PaneDragOverlay } from "./pane-drag-overlay.tsx";
import { paneTerminals } from "./tab-status.ts";
import { countPanelCommit } from "./terminal-test-hooks.ts";
import { usePaneDrag } from "./use-pane-drag.ts";
import { WindowSceneRole } from "./window-scene.ts";
import { WorkbenchPane } from "./workbench-pane.tsx";

// Pane region of a Tab (one layout tree on the single-canvas stage). All Tabs of all Spaces stay mounted (ADR-0028), so switching only re-renders
// the outgoing and incoming foreground Tabs (SIGO-298): props here carry only this Tab's own values (focus, zoom, resize are constants for background Tabs),
// callbacks route through a stable `PaneActions` instance, and the component is wrapped in `memo` -- at 63 mounted terminals, a full-tree re-render takes 12-21 ms (production build,
// measured on daily core in `.scratch/sigo-282/real-core-bench`); React Compiler memoizes inside the component only and cannot prevent the parent from recreating elements for every Tab.

type Machine = NonNullable<TerminalDirectory["cores"][number]["machine"]>;

/** Pane operations on the workbench: the workbench swaps in the latest implementation on each commit while keeping the reference stable (so Tab panel memoization is not invalidated by callbacks). */
export interface PaneActionHandlers {
  focus(paneId: string): void;
  toggleZoom(paneId: string): void;
  split(direction: "right" | "down", paneId: string): void;
  close(paneId: string): void;
  rename(intent: RenamePaneIntent): void;
  end(paneId: string): void;
  viewers(paneId: string, viewers: readonly ControlHolder[]): void;
  startResize(root: LayoutNode, paneId: string): void;
  /** Adjust divider via keyboard (returns whether adjustment started). */
  adjust(target: DividerTarget, element: HTMLElement): boolean;
  resizeSplit(spaceId: string, tabId: string, change: SplitResize): void;
  movePane(spaceId: string, tabId: string, paneId: string, target: MovePaneTarget): void;
  refreshTerminals(): void;
  refreshLayout(): void;
}

const IDLE: PaneActionHandlers = {
  focus: () => undefined,
  toggleZoom: () => undefined,
  split: () => undefined,
  close: () => undefined,
  rename: () => undefined,
  end: () => undefined,
  viewers: () => undefined,
  startResize: () => undefined,
  adjust: () => false,
  resizeSplit: () => undefined,
  movePane: () => undefined,
  refreshTerminals: () => undefined,
  refreshLayout: () => undefined,
};

export class PaneActions implements PaneActionHandlers {
  #handlers = IDLE;

  /** Called by the workbench on each commit (insertion phase) so subsequent events and child effects use this render's implementation. */
  update(handlers: PaneActionHandlers): void {
    this.#handlers = handlers;
  }

  focus = (paneId: string) => this.#handlers.focus(paneId);
  toggleZoom = (paneId: string) => this.#handlers.toggleZoom(paneId);
  split = (direction: "right" | "down", paneId: string) => this.#handlers.split(direction, paneId);
  close = (paneId: string) => this.#handlers.close(paneId);
  rename = (intent: RenamePaneIntent) => this.#handlers.rename(intent);
  end = (paneId: string) => this.#handlers.end(paneId);
  viewers = (paneId: string, viewers: readonly ControlHolder[]) =>
    this.#handlers.viewers(paneId, viewers);
  startResize = (root: LayoutNode, paneId: string) => this.#handlers.startResize(root, paneId);
  adjust = (target: DividerTarget, element: HTMLElement) => this.#handlers.adjust(target, element);
  resizeSplit = (spaceId: string, tabId: string, change: SplitResize) =>
    this.#handlers.resizeSplit(spaceId, tabId, change);
  movePane = (spaceId: string, tabId: string, paneId: string, target: MovePaneTarget) =>
    this.#handlers.movePane(spaceId, tabId, paneId, target);
  refreshTerminals = () => this.#handlers.refreshTerminals();
  refreshLayout = () => this.#handlers.refreshLayout();
}

export interface TabPanelProps {
  environmentId: string;
  coreId: string;
  spaceId: string;
  tab: { id: string; root: LayoutNode };
  /** Single-canvas stage (SIGO-286): card positions for this tree are supplied by the layout engine. */
  stage: CanvasStage | undefined;
  layoutVersion: number | undefined;
  /** Whether this Tab is in the foreground. */
  visible: boolean;
  /** Foreground, page visible, and core connected: Panes can gain attention (take control). Always false for background Tabs. */
  live: boolean;
  computerActive?: boolean;
  /** Focused Pane of the foreground Tab; undefined for background Tabs. */
  focused: string | undefined;
  /** Zoomed Pane in the foreground Tab. */
  expanded: string | undefined;
  /** Foreground Tab and zoomable. */
  canZoom: boolean;
  /** Foreground Tab and divider-adjustable. */
  adjustable: boolean;
  splitPreview: SplitPreview | undefined;
  /** Layout cannot be edited (saving or unreadable). */
  disabled: boolean;
  /** Pane drag-to-rearrange disabled for this computer (e.g. older Host daemon rejected `move-pane`). */
  dragDisabled?: boolean | undefined;
  repository: RepositoryProjection | undefined;
  /** Number of recoveries after local core disconnects: rotate key to remount Panes. */
  recoveries: number;
  /** Target state when this core is an `hc machine` target: single-target disconnects only pause these Panes (SIGO-259). */
  machine: Machine | undefined;
  /** Number of recoveries after this machine target disconnects: rotate key on only these Panes to reattach. */
  machineRecoveries: number;
  actions: PaneActions;
}

export const WorkbenchTabPanel = memo(function WorkbenchTabPanel({
  environmentId,
  coreId,
  spaceId,
  tab,
  stage,
  layoutVersion,
  visible,
  live,
  computerActive = true,
  focused,
  expanded,
  canZoom,
  adjustable,
  splitPreview,
  disabled,
  dragDisabled = false,
  repository,
  recoveries,
  machine,
  machineRecoveries,
  actions,
}: TabPanelProps) {
  const host = useRef<HTMLDivElement>(null);
  const windowRole = use(WindowSceneRole);
  const presented = visible && windowRole !== "hidden";
  const { root } = tab;
  // Single-canvas: hand the Tab tree, zoomed Pane, and visibility to the layout engine so cards and canvas reflow in the same task as React DOM commit.
  const key = tabKey(spaceId, tab.id);
  useLayoutEffect(() => {
    countPanelCommit(`${spaceId}:${tab.id}`);
    const element = host.current;
    if (!stage || !element) return;
    stage.setTab(key, { root, expanded, presented: visible, element });
  });
  useLayoutEffect(() => {
    if (!stage) return;
    return () => stage.removeTab(key);
  }, [stage, key]);
  const expected = paneTerminals((expanded && findPane(root, expanded)) || root).length;
  const paneCount = paneIds(root).length;
  const canDrag = visible && !disabled && !dragDisabled && !expanded && paneCount > 1;
  const drag = usePaneDrag({
    enabled: canDrag,
    layoutVersion,
    root,
    stage,
    tab: key,
    stageHost: host,
    onDrop: (paneId, target) => actions.movePane(spaceId, tab.id, paneId, target),
  });
  return (
    <div
      ref={host}
      className="workbench-tree"
      hidden={!visible}
      inert={!visible}
      aria-hidden={!visible || undefined}
      data-scene-expected={expected}
      data-scene-space={spaceId}
      data-scene-tab={tab.id}
      data-scene-layout={layoutVersion}
      data-panes={paneDensity(paneCount)}
      data-engine-layout=""
    >
      {/* Render panes only once the stage is ready (SIGO-339): the stage is created in the same synchronous commit after mounting the main region, before the first frame; panes mount directly in the flat engine-laid-out structure without mounting under another layout first. */}
      {stage && (
        <LayoutTree
          root={root}
          engine={{ stage, tab: key }}
          expanded={expanded}
          resizeDisabled={disabled}
          preview={splitPreview}
          onAdjust={(target, element) => adjustable && actions.adjust(target, element)}
          onResize={(change) => actions.resizeSplit(spaceId, tab.id, change)}
          renderPane={(node) => {
            const resizeControl =
              visible && !expanded
                ? {
                    disabled: !adjustable || !focusedDivider(root, node.id),
                    onStart: () => actions.startResize(root, node.id),
                  }
                : undefined;
            const isSolo = paneCount === 1 || expanded === node.id;
            const isDragging = drag.active?.paneId === node.id;
            if (isFilePane(node)) {
              const filePath = node.content?.file?.path ?? "";
              const fileTitle = filePathBasename(filePath) || "File";
              return (
                <FilePaneCard
                  key={`file:${environmentId}:${coreId}:${tab.id}:${node.id}:${filePath}:${recoveries}:${machineRecoveries}`}
                  environmentId={environmentId}
                  coreId={coreId}
                  absolutePath={filePath}
                  focused={focused === node.id}
                  solo={isSolo}
                  visible={live}
                  expanded={expanded === node.id}
                  zoomDisabled={!canZoom}
                  closeDisabled={disabled}
                  draggable={canDrag}
                  dragging={isDragging}
                  onHeaderPointerDown={
                    canDrag
                      ? (event) =>
                          drag.startDrag(
                            event,
                            node.id,
                            { title: fileTitle, icon: <FilePaneHeaderIcon /> },
                            () => actions.focus(node.id),
                          )
                      : undefined
                  }
                  resize={resizeControl}
                  onFocus={() => actions.focus(node.id)}
                  onToggleExpand={() => actions.toggleZoom(node.id)}
                  onSplit={(direction) => actions.split(direction, node.id)}
                  onClose={() => actions.close(node.id)}
                />
              );
            }
            const hasUnknownContent =
              node.type !== "block" ||
              (node.content !== null &&
                node.content !== undefined &&
                !isTerminalPane(node) &&
                Object.keys(node.content).length > 0);
            if (hasUnknownContent) {
              const unknownDraggable = canDrag && node.type === "block";
              const unknownTitle = node.title?.trim() || "Unsupported pane";
              return (
                <UnknownPaneCard
                  key={`unknown:${environmentId}:${coreId}:${tab.id}:${node.id}`}
                  title={node.title}
                  focused={focused === node.id}
                  solo={isSolo}
                  expanded={expanded === node.id}
                  zoomDisabled={!canZoom}
                  closeDisabled={disabled}
                  draggable={unknownDraggable}
                  dragging={isDragging}
                  onHeaderPointerDown={
                    unknownDraggable
                      ? (event) =>
                          drag.startDrag(
                            event,
                            node.id,
                            { title: unknownTitle, icon: <FilePaneHeaderIcon /> },
                            () => actions.focus(node.id),
                          )
                      : undefined
                  }
                  resize={resizeControl}
                  onFocus={() => actions.focus(node.id)}
                  onToggleExpand={() => actions.toggleZoom(node.id)}
                  onClose={node.type === "block" ? () => actions.close(node.id) : undefined}
                />
              );
            }
            const address = node.type === "block" ? (node.content?.terminal ?? "") : "";
            const viewportKey = `sigo:viewport:${JSON.stringify([environmentId, coreId, tab.id, node.id, address || undefined])}`;
            return (
              <WorkbenchPane
                // Local core or this machine target recovered after disconnect: rotate key to remount and reconnect the Pane to the terminal stream.
                key={`${viewportKey}:${recoveries}:${machineRecoveries}`}
                viewportKey={viewportKey}
                root={root}
                node={node}
                environmentId={environmentId}
                coreId={coreId}
                address={address}
                spaceId={spaceId}
                tabId={tab.id}
                machine={machine}
                machineRecoveries={machineRecoveries}
                repository={repository}
                focused={focused === node.id}
                solo={isSolo}
                expanded={expanded === node.id}
                zoomDisabled={!canZoom}
                canDrag={canDrag}
                dragging={isDragging}
                onStartDrag={drag.startDrag}
                resizeVisible={visible && !expanded}
                resizeDisabled={!adjustable || !focusedDivider(root, node.id)}
                visible={live}
                computerActive={computerActive}
                presented={presented}
                closeDisabled={disabled}
                actions={actions}
              />
            );
          }}
        />
      )}
      {visible && <PaneDragOverlay active={drag.active} />}
    </div>
  );
});

/** Card spacing tier (decision 0022): tighten gaps above 4 Panes to preserve column count; a single Pane is still a card. */
function paneDensity(count: number): "cards" | "dense" {
  return count > 4 ? "dense" : "cards";
}

/** All Pane ids in the layout tree (depth-first). */
export function paneIds(node: LayoutNode): string[] {
  if (node.type === "row" || node.type === "column") return (node.children ?? []).flatMap(paneIds);
  return [node.id];
}
