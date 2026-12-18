import { useStore } from "@sigo/state/react";
import type { TerminalReference } from "@sigo/terminals/contract";

import {
  useWindowScene,
  type WindowSceneChoice,
  type WindowSceneHandoff,
  type WindowSceneTarget,
  type WindowWorkbenchTarget,
} from "./window-scene.ts";

/**
 * Pending selection (ADR-0025 revision): the sidebar entry switches visual highlight on the next
 * frame after click while the main stage keeps the old view until the new scene commits. `choice`
 * is the clicked entry (terminal for Inbox, workbench for Space/Tab); `target` is the resolved
 * scene target, which may not be resolved yet. Screen-reader semantics (aria-current / aria-pressed /
 * aria-selected) still follow the committed scene.
 */
export interface PendingChoice {
  choice: WindowSceneChoice;
  target: WindowSceneTarget | undefined;
}

export function pendingChoice(
  state: ReturnType<WindowSceneHandoff["snapshot"]>,
): PendingChoice | undefined {
  // Local redraw wait (`holding`, <= 150 ms) does not pre-switch the sidebar entry: sidebar and main stage switch on the same frame once redraw finishes (SIGO-299).
  if (state.phase !== "opening" || !state.request) return undefined;
  const { intent, target } = state.request;
  const choice = intent.choice ?? target;
  return choice && { choice, target };
}

/**
 * Subscribes only to the value derived from the pending choice (SIGO-296): each scene state change
 * creates a new snapshot, so subscribing to the whole snapshot would re-render every sidebar row and
 * tab on every click. Selecting a primitive per row ensures only rows whose highlight changed re-render.
 */
function usePendingSelector<T>(select: (pending: PendingChoice | undefined) => T): T {
  const scene = useWindowScene();
  return useStore(scene.store, (state) => select(pendingChoice(state.scene)));
}

/** Pending workbench: prefers the resolved target; undefined while an Inbox entry has not resolved its pane. */
function pendingWorkbench(pending: PendingChoice): WindowWorkbenchTarget | undefined {
  if (pending.target?.kind === "workbench") return pending.target;
  if (pending.choice.kind === "workbench") return pending.choice;
  return undefined;
}

/** Visual selection for an Inbox row: matches only the selected terminal while a choice is pending. */
export function inboxRowSelected(
  pending: PendingChoice | undefined,
  reference: TerminalReference,
  current: boolean,
) {
  if (!pending) return current;
  const { choice } = pending;
  return (
    choice.kind === "terminal" &&
    choice.reference.environmentId === reference.environmentId &&
    choice.reference.coreId === reference.coreId &&
    choice.reference.terminalId === reference.terminalId
  );
}

interface SpaceKey {
  environmentId: string;
  coreId: string;
  spaceId: string;
}

function sameSpace(a: SpaceKey, b: SpaceKey) {
  return a.environmentId === b.environmentId && a.coreId === b.coreId && a.spaceId === b.spaceId;
}

/** Visual selection for a Space row: follows the target workbench when known, otherwise keeps the current selection. */
export function spaceRowSelected(
  pending: PendingChoice | undefined,
  space: SpaceKey,
  current: boolean,
) {
  const workbench = pending && pendingWorkbench(pending);
  return workbench ? sameSpace(workbench, space) : current;
}

/** Visual selection for the tab bar: switches early only when changing tabs within the same Space (switching Spaces replaces the bar). */
export function selectedTabFor(
  pending: PendingChoice | undefined,
  space: SpaceKey | undefined,
  selectedTabId: string | undefined,
) {
  const workbench = pending && pendingWorkbench(pending);
  if (!workbench?.tabId || !space || !sameSpace(workbench, space)) return selectedTabId;
  return workbench.tabId;
}

/** Visual selection for an Inbox row; re-renders only when this row's result changes. */
export function useInboxRowSelected(reference: TerminalReference, current: boolean): boolean {
  return usePendingSelector((pending) => inboxRowSelected(pending, reference, current));
}

/** Visual selection for a Space row; re-renders only when this row's result changes. */
export function useSpaceRowSelected(space: SpaceKey, current: boolean): boolean {
  return usePendingSelector((pending) => spaceRowSelected(pending, space, current));
}

/** Tab ID highlighted early in the tab bar (while switching tabs within the same Space), or undefined. */
export function usePendingTabId(space: SpaceKey | undefined): string | undefined {
  return usePendingSelector((pending) => pending && selectedTabFor(pending, space, undefined));
}
