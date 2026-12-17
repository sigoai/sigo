// Focused-pane publication for one core workbench: resolve the focused terminal projection, then
// publish the focused terminal and focused root before paint so Inbox, Space, Files, and Scratch
// update on the same frame.
import { formatTerminalId } from "@sigo/terminals/contract";
import { useLayoutEffect } from "react";

import {
  resolveProjectedTerminal,
  useEnvironmentTerminal,
} from "../environment/environment-terminal-store.ts";
import { clearFocusedRoot, publishFocusedRoot, type FocusedRootTarget } from "./focused-root.ts";
import { publishFocusedTerminal } from "./focused-terminal.ts";
import { paneEntry } from "./pane-status.ts";
import type { WorkbenchScene } from "./workbench-layout-scene.ts";

export function useWorkbenchFocus(scene: WorkbenchScene) {
  const {
    core,
    environmentId,
    windowRole,
    client,
    stores,
    windowScene,
    inbox,
    space,
    focusedNode,
  } = scene;

  const focusedAddress = focusedNode?.content?.terminal;
  const focusedProjected = useEnvironmentTerminal(client, core.coreId, focusedAddress);
  const focusedEntry = resolveProjectedTerminal(
    client,
    focusedProjected,
    core.terminals,
    focusedAddress,
  );
  const focusedCwd = focusedEntry?.cwd;
  const focusedReported = focusedAddress
    ? paneEntry(inbox?.entries ?? [], {
        environmentId,
        coreId: core.coreId,
        terminalId: focusedAddress,
      })
    : undefined;

  // Register focus on the displayed Pane before paint so Inbox, Space, Files rail, and Scratch update on the same frame.
  const focusAddress = focusedNode?.type === "block" ? focusedNode.content?.terminal : undefined;
  const focusFilePath =
    !focusAddress && focusedNode?.type === "block" ? focusedNode.content?.file?.path : undefined;
  const focusSpaceId = !focusAddress && !focusFilePath ? space?.id : undefined;
  const focusSpaceFolder =
    !focusAddress && !focusFilePath && typeof space?.folder === "string" ? space.folder : null;
  const focusCwd = focusedReported?.cwd ?? focusedCwd ?? null;
  const focusTitle =
    focusedNode?.title ||
    focusedReported?.title ||
    focusedEntry?.name ||
    focusedEntry?.title ||
    focusAddress ||
    "Pane";
  const machineName = core.machine?.name;
  const focusPaneId = focusedNode?.type === "block" ? focusedNode.id : undefined;
  useLayoutEffect(() => {
    if (!focusAddress || windowRole === "hidden") return;
    const release = publishFocusedTerminal(stores, {
      environmentId,
      coreId: core.coreId,
      address: focusAddress,
      terminalId: formatTerminalId(focusAddress, machineName),
      cwd: focusCwd,
      title: focusTitle,
      paneId: focusPaneId,
    });
    // Focused terminal registered: Inbox now follows it, clearing any in-place presentation hint.
    windowScene.selection.settleFocus();
    return release;
  }, [
    stores,
    environmentId,
    core.coreId,
    focusAddress,
    machineName,
    focusCwd,
    focusTitle,
    focusPaneId,
    windowRole,
    windowScene,
  ]);
  useLayoutEffect(() => {
    if (windowRole === "hidden") return;
    let target: FocusedRootTarget | undefined;
    if (focusAddress) {
      target = {
        kind: "terminal",
        environmentId,
        coreId: core.coreId,
        address: focusAddress,
        cwd: focusCwd,
        paneId: focusPaneId,
      };
    } else if (focusFilePath) {
      target = {
        kind: "file",
        environmentId,
        coreId: core.coreId,
        path: focusFilePath,
        paneId: focusPaneId,
      };
    } else if (focusSpaceId) {
      target = {
        kind: "space",
        environmentId,
        coreId: core.coreId,
        spaceId: focusSpaceId,
        folder: focusSpaceFolder,
      };
    }
    if (!target) return;
    publishFocusedRoot(target);
    return () => clearFocusedRoot(target);
  }, [
    environmentId,
    core.coreId,
    focusAddress,
    focusCwd,
    focusFilePath,
    focusPaneId,
    focusSpaceId,
    focusSpaceFolder,
    windowRole,
  ]);

  return { focusedAddress, focusedCwd, focusedEntry, focusedProjected, focusedReported };
}

export type WorkbenchFocus = ReturnType<typeof useWorkbenchFocus>;
