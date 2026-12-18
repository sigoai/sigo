// Pane split, file-pane, and terminal lifecycle actions for one core workbench: direct split,
// open-file pane, split-beside, created terminal routing, close/end pane, and per-pane viewers.
import { findFilePane, layoutIds, paneName, type SplitDirection } from "@sigo/layout/contract";
import type { ControlHolder } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent } from "react";

import { useProvideOpenFilePane } from "../files/file-pane-requests.ts";
import { locateTerminal } from "../inbox/use-inbox-navigation.ts";
import { captureFocus, returnFocus } from "./focus-return.ts";
import { containsPane, findPane } from "./layout-tree.tsx";
import type { CreatedTerminal } from "./new-terminal.tsx";
import { requestPaneFocus, useProvideSplitBeside } from "./pane-requests.ts";
import { paneTerminals } from "./tab-status.ts";
import { useCloseKeeping } from "./use-close-keeping.ts";
import { viewerNames } from "./viewer-presence.ts";
import type { LayoutEditing } from "./workbench-layout-editing.ts";
import type { WorkbenchScene } from "./workbench-layout-scene.ts";
import { visiblePanel } from "./workbench-navigation-actions.tsx";
import { workbenchPosition } from "./workbench-position.ts";
import { paneIds } from "./workbench-tab-panel.tsx";

export function useWorkbenchPanes(scene: WorkbenchScene, editing: LayoutEditing) {
  const { submit, canSplit } = editing;
  const closeKeeping = useCloseKeeping(scene, submit);
  const {
    core,
    refreshTerminals,
    environmentId,
    windowRole,
    onThisComputer,
    openWorkbench,
    stores,
    machineOffline,
    layout,
    setZoom,
    pendingPaneFocusRef,
    focusPane,
    paneViewers,
    setPaneViewers,
    setCreating,
    ending,
    setEnding,
    creatingOpenerRef,
    space,
    tab,
    focused,
    disabled,
  } = scene;

  function reportViewers(paneId: string, viewers: readonly ControlHolder[]) {
    setPaneViewers((current) => {
      if (JSON.stringify(current[paneId] ?? []) === JSON.stringify(viewers)) return current;
      const next = { ...current };
      if (viewers.length) next[paneId] = viewers;
      else delete next[paneId];
      return next;
    });
  }
  const viewers = tab
    ? viewerNames(
        paneIds(tab.root).map((id) => paneViewers[id] ?? []),
        onThisComputer,
      )
    : [];

  // When layout references a terminal not yet in the directory (just created by another device), re-fetch the directory so the Pane can connect to it.
  const unknownTerminals = (tab ? paneTerminals(tab.root) : [])
    .filter((address) => !core.terminals.some((terminal) => terminal.terminalId === address))
    .join(" ");
  const refreshDirectory = useEffectEvent(refreshTerminals);
  useEffect(() => {
    if (unknownTerminals && !machineOffline) refreshDirectory();
  }, [unknownTerminals, machineOffline]);

  /** Cancel creation: restore focus to the opener element; if gone (e.g. opened from Cmd+K), return focus to the focused Pane's terminal. */
  function cancelCreating() {
    setCreating(false);
    const fallback = focused;
    returnFocus(
      creatingOpenerRef.current,
      () =>
        fallback &&
        tab &&
        space &&
        requestPaneFocus(stores, {
          environmentId,
          coreId: core.coreId,
          spaceId: space.id,
          tabId: tab.id,
          paneId: fallback,
        }),
    );
    creatingOpenerRef.current = null;
  }

  /** Split a Pane directly, opening a login shell in the same directory; defaults to the focused Pane. */
  function split(direction: SplitDirection, targetPaneId = focused): void | false {
    if (!canSplit || !space || !tab || !targetPaneId) return false;
    const targetNode = findPane(tab.root, targetPaneId);
    const opener = captureFocus();
    const id = crypto.randomUUID();
    return submit(
      {
        kind: "create-terminal",
        id,
        placement: {
          kind: "split-current-directory",
          spaceId: space.id,
          tabId: tab.id,
          paneId: targetPaneId,
          direction,
          terminal: targetNode?.content?.terminal ?? null,
        },
        run: { kind: "shell" },
        worktree: null,
      },
      (created) => {
        const paneId = created?.paneId ?? layoutIds({ id }).paneId;
        const current = workbenchPosition(stores);
        const active = captureFocus();
        if (
          (active && active !== opener) ||
          !current ||
          current.environmentId !== environmentId ||
          current.coreId !== core.coreId ||
          current.spaceId !== space.id ||
          current.tabId !== tab.id ||
          current.paneId !== targetPaneId
        )
          return;
        pendingPaneFocusRef.current = {
          spaceId: space.id,
          tabId: tab.id,
          paneId,
          opener,
          input: true,
        };
        focusPane(paneId);
        setZoom(undefined);
      },
    );
  }

  // Pinning a file from the Files rail or Peek overlay: focuses an existing File pane for that path in the active Tab,
  // or opens a new File pane beside the target/focused pane via `open-file-pane` CAS write (ADR-0039, SIGO-432).
  useProvideOpenFilePane(
    windowRole === "active" && canSplit && space && tab && focused
      ? { environmentId, coreId: core.coreId }
      : undefined,
    async (absolutePath, options) => {
      if (!space || !tab || !focused) return false;
      const existing = findFilePane(tab.root, absolutePath);
      if (existing) {
        focusPane(existing.id);
        setZoom(undefined);
        queueMicrotask(() => {
          const anchor = visiblePanel(space.id, tab.id)?.querySelector<HTMLElement>(
            `[data-layout-pane="${CSS.escape(existing.id)}"]`,
          );
          anchor?.focus({ preventScroll: true });
        });
        return true;
      }
      const targetPaneId =
        options?.targetPaneId && containsPane(tab.root, options.targetPaneId)
          ? options.targetPaneId
          : focused;
      const direction = options?.direction ?? "right";
      const id = crypto.randomUUID();
      const expectedPaneId = layoutIds({ id }).paneId;
      return new Promise<boolean>((resolve) => {
        const started = submit(
          {
            kind: "open-file-pane",
            id,
            spaceId: space.id,
            tabId: tab.id,
            paneId: targetPaneId,
            direction,
            path: absolutePath,
          },
          (result) => {
            const nextPaneId = result?.focusedPaneId ?? result?.paneId ?? expectedPaneId;
            focusPane(nextPaneId);
            setZoom(undefined);
            pendingPaneFocusRef.current = {
              spaceId: space.id,
              tabId: tab.id,
              paneId: nextPaneId,
              opener: captureFocus(),
            };
            resolve(true);
          },
          undefined,
          () => resolve(false),
        );
        if (started === false) resolve(false);
      });
    },
  );

  // Opening an existing terminal beside the focused pane from the palette or Peek.
  useProvideSplitBeside(
    windowRole === "active" && canSplit && space && tab && focused
      ? { environmentId, coreId: core.coreId, paneId: focused }
      : undefined,
    (address, pin) => {
      if (!space || !tab || !focused || !layout.data) return false;
      if (pin && locateTerminal(layout.data.value, address, workbenchPosition(stores))) {
        pin.onExisting();
        return true;
      }
      const id = crypto.randomUUID();
      const { paneId } = layoutIds({ id });
      return (
        submit(
          {
            kind: "split-pane",
            id,
            spaceId: space.id,
            tabId: tab.id,
            paneId: focused,
            terminal: address,
            direction: pin?.direction ?? "right",
          },
          () => {
            focusPane(paneId);
            setZoom(undefined);
            requestPaneFocus(stores, {
              environmentId,
              coreId: core.coreId,
              spaceId: space.id,
              tabId: tab.id,
              paneId,
            });
            pin?.onPinned(paneId);
          },
          // A concurrent layout change may already have opened this terminal. Let the user see the new layout before retrying.
          pin && layout.data.version,
          pin?.onRejected,
        ) !== false
      );
    },
  );

  /** New terminal created: inside the same core, select its Tab and Pane directly; across Spaces or Computers, switch to that workbench. */
  function created({
    environmentId: computer,
    coreId,
    spaceId: target,
    tabId,
    paneId,
  }: CreatedTerminal) {
    setCreating(false);
    creatingOpenerRef.current = null;
    if (computer === environmentId) refreshTerminals();
    openWorkbench({
      kind: "workbench",
      environmentId: computer,
      coreId,
      spaceId: target,
      ...(tabId && { tabId }),
      paneId,
    });
  }

  /** Close Pane (keep running, SIGO-197): remove from layout and clear shared label; the terminal stays owned by core and reachable by other clients. */
  function close(paneId: string) {
    const node = tab && findPane(tab.root, paneId);
    if (!space || !tab || node?.type !== "block") return false;
    const terminal = core.terminals.find(({ terminalId }) => terminalId === node.content?.terminal);
    const name =
      paneName(node) ||
      node.content?.file?.path.split(/[/\\]/).at(-1) ||
      terminal?.name ||
      terminal?.title ||
      terminal?.program?.name ||
      "Terminal";
    return closeKeeping(
      {
        kind: "close-pane",
        spaceId: space.id,
        tabId: tab.id,
        paneId,
        disposition: "keep",
      },
      name,
    );
  }

  /** End terminal (Herdr App's pane.close): remove from layout first, then ask Environment to end the process. */
  function endTerminal(paneId: string) {
    const node = tab && findPane(tab.root, paneId);
    const address = node?.type === "block" ? node.content?.terminal : undefined;
    if (disabled || !space || !tab || !address) return;
    const target = { spaceId: space.id, tabId: tab.id, paneId };
    // The computer ends a shell at its prompt right away. Anything else, or a state it cannot confirm, asks first.
    return submit({ kind: "close-pane", ...target, disposition: "end-if-idle" }, (applied) => {
      if (applied?.needsConfirmation) setEnding({ ...target, address });
    });
  }

  const endingNode = ending && tab && findPane(tab.root, ending.paneId);
  const canConfirmEnd =
    !disabled &&
    !!ending &&
    space?.id === ending.spaceId &&
    tab?.id === ending.tabId &&
    endingNode?.type === "block" &&
    endingNode.content?.terminal === ending.address;
  function confirmEnd() {
    if (!ending || !canConfirmEnd) return;
    if (
      submit({
        kind: "close-pane",
        spaceId: ending.spaceId,
        tabId: ending.tabId,
        paneId: ending.paneId,
        disposition: "end",
      }) !== false
    )
      setEnding(undefined);
  }

  return {
    viewers,
    reportViewers,
    cancelCreating,
    split,
    created,
    close,
    endTerminal,
    endingNode,
    canConfirmEnd,
    confirmEnd,
    closeKeeping,
  };
}

export type WorkbenchPanes = ReturnType<typeof useWorkbenchPanes>;
