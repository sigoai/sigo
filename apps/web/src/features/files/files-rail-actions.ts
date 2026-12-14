import type { FilesPrefetchController } from "@sigo/files/client";
import type { TerminalReference } from "@sigo/terminals/contract";

import { toast } from "../../ui/index.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { desktopFileActionResultSchema } from "../desktop/desktop-workbench.ts";
import { getTerminalPaneTarget } from "../workbench/terminal-pane-targets.ts";
import type { TerminalControlSnapshot } from "../workbench/terminal-session-types.ts";
import type { useWorkbenchStores } from "../workbench/workbench-stores.tsx";
import type { FilePeekTarget } from "./file-peek-state.ts";
import type { FilesRailSnapshot } from "./files-rail-panels.tsx";
import { joinRootAndRelativePath, sendTextToTerminalTarget } from "./files-send-to-terminal.ts";

interface FilesRailActionOptions {
  readonly snapshot: FilesRailSnapshot;
  readonly isOffline: boolean;
  readonly prefetchRef: { current: FilesPrefetchController | null };
  readonly reportOfflineBlockedFile: (path: string) => void;
  readonly onPeekFile: ((target: FilePeekTarget) => void) | undefined;
  readonly onOpenAsPane: ((target: FilePeekTarget) => void) | undefined;
  readonly targetEnvId: string;
  readonly computerName: string | undefined;
  readonly isRemoteComputer: boolean;
  readonly activeRootPath: string | undefined;
  readonly desktopBridge: DesktopWorkbench | undefined;
  readonly stores: ReturnType<typeof useWorkbenchStores>;
  readonly targetReference: TerminalReference | undefined;
}

export function useFilesRailActions(options: FilesRailActionOptions) {
  const {
    snapshot,
    isOffline,
    prefetchRef,
    reportOfflineBlockedFile,
    onPeekFile,
    onOpenAsPane,
    targetEnvId,
    computerName,
    isRemoteComputer,
    activeRootPath,
    desktopBridge,
    stores,
    targetReference,
  } = options;

  function buildPeekTarget(filePath: string): FilePeekTarget | null {
    const activeRoot = snapshot.activeRoot;
    if (!activeRoot) return null;
    return {
      environmentId: targetEnvId,
      rootHandle: activeRoot.handle,
      rootName: activeRoot.name,
      rootPath: activeRoot.rootPath,
      path: filePath,
      revision: activeRoot.revision,
      ...(computerName !== undefined && { computerName }),
      isRemoteComputer: isRemoteComputer || activeRoot.isRemoteMachine,
      origin: "rail",
      defaultView: snapshot.changedOnly ? "diff" : "file",
    };
  }

  function activateFile(filePath: string): void {
    if (isOffline) {
      prefetchRef.current?.hoverEnd();
      reportOfflineBlockedFile(filePath);
      return;
    }
    const target = buildPeekTarget(filePath);
    if (!target || !onPeekFile) return;
    prefetchRef.current?.hoverEnd();
    onPeekFile(target);
  }

  function openFileAsPane(filePath: string): void {
    if (isOffline) {
      prefetchRef.current?.hoverEnd();
      reportOfflineBlockedFile(filePath);
      return;
    }
    const target = buildPeekTarget(filePath);
    if (!target || !onOpenAsPane) return;
    prefetchRef.current?.hoverEnd();
    onOpenAsPane(target);
  }

  async function insertPathIntoTarget(
    relativePath: string,
    expectedControl: TerminalControlSnapshot | undefined,
  ): Promise<void> {
    const handle = getTerminalPaneTarget(stores, targetReference);
    if (!handle) {
      toast.error("No active terminal to insert into.");
      return;
    }
    const outcome = await sendTextToTerminalTarget(handle, relativePath, {
      ...(expectedControl && { expectedControl }),
    });
    if (outcome.status === "aborted" && outcome.reason === "taken_over") {
      const who = outcome.holderName ?? "Another device";
      toast.error(`${who} just took control of ${handle.title}. Nothing was sent.`);
    } else if (outcome.status === "unknown") {
      toast.error("Insert outcome unknown. Check the terminal before retrying.");
    } else if (outcome.status === "aborted") {
      toast.error(`Could not insert into ${handle.title}.`);
    }
  }

  async function openInEditor(relativePath: string): Promise<void> {
    const absPath = joinRootAndRelativePath(activeRootPath, relativePath);
    if (!desktopBridge?.files || !absPath) return;
    const raw = await desktopBridge.files.openPath(absPath);
    const parsed = desktopFileActionResultSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.ok) {
      toast.error("Could not open file in editor.");
    }
  }

  async function revealInFinder(relativePath: string): Promise<void> {
    const absPath = joinRootAndRelativePath(activeRootPath, relativePath);
    if (!desktopBridge?.files || !absPath) return;
    const raw = await desktopBridge.files.revealInFolder(absPath);
    const parsed = desktopFileActionResultSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.ok) {
      toast.error("Could not reveal file in Finder.");
    }
  }

  return {
    buildPeekTarget,
    activateFile,
    openFileAsPane,
    insertPathIntoTarget,
    openInEditor,
    revealInFinder,
  };
}
