import {
  createFilesTreeModel,
  type FilesPrefetchController,
  type FilesTreeModel,
  type FilesTreeStoreState,
} from "@sigo/files/client";
import {
  useFilesDirectoryLoader,
  useFilesTreeState,
  useShallow,
  type FilesFocusedRootTarget,
} from "@sigo/files/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type KeyboardEvent } from "react";

import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { remoteFilesScope } from "../security/access-scopes.ts";
import {
  resolveEffectiveFocusedRoot,
  toRootTargetPayload,
  useFocusedRoot,
} from "../workbench/focused-root.ts";
import { useFocusedTerminal } from "../workbench/focused-terminal.ts";
import { useShortcutHint } from "../workbench/shortcuts.ts";
import {
  getTerminalPaneTarget,
  type TerminalPaneTargetHandle,
} from "../workbench/terminal-pane-targets.ts";
import type { TerminalControlSnapshot } from "../workbench/terminal-session-types.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { useWorkbenchStores } from "../workbench/workbench-stores.tsx";
import { buildFileActionMenuItems } from "./file-actions-menu.tsx";
import type { FilePeekTarget } from "./file-peek-state.ts";
import { copyFileText } from "./file-view-shared.tsx";
import { FilesChangesList } from "./files-changes-list.tsx";
import { getFilesChannelClient } from "./files-channel-registry.ts";
import { endFilesRailDrag, startFilesRailDrag } from "./files-drag.ts";
import { useFilesOfflineCoordination } from "./files-offline-state.ts";
import { useFilesRailActions } from "./files-rail-actions.ts";
import {
  FilesRailContextMenu,
  FilesRailFilter,
  FilesRailHeader,
  FilesRailNotices,
} from "./files-rail-panels.tsx";
import { joinRootAndRelativePath } from "./files-send-to-terminal.ts";
import { FilesTreeView, type FilesTreeContextMenuRequest } from "./files-tree-view.tsx";
import { useFilesRailData, useFilesRailPrefetch } from "./use-files-rail-data.ts";

// Files rail (Decision 0081, DeskFiles board): flat full-height rail on the right mirroring the left sidebar.
// Follows the focused pane's Files root (Git top-level or cwd outside a repository), preserves independent
// per-root expansion/selection/scroll, supports pinning, and shows the Computer name only for remote computers.
// Header tabs switch between the Files tree and the Changes list (uncommitted changes relative to HEAD).

export interface FilesRailProps {
  readonly open: boolean;
  /** Hide and mark inert when another right-rail profile is active while keeping tree state mounted. */
  readonly hidden?: boolean | undefined;
  /** Optional close callback when rendered standalone outside DeskShell's persistent right anchor. */
  readonly onClose?: (() => void) | undefined;
  /** Keep the DOM tree hibernated after the first open so collapse animations and reopens have zero flicker. */
  readonly keepMounted?: boolean | undefined;
  /** Whether the target Computer is currently offline (transport lost or core lost). */
  readonly computerOffline?: boolean | undefined;
  /** Display name of the currently focused computer (shown in root detail only when viewing another computer). */
  readonly computerName?: string | undefined;
  /** Optional injected tree model (for tests or shared parent state in Stage 3). */
  readonly model?: FilesTreeModel | undefined;
  /** Optional Desktop bridge from the workbench router context (gates local-only OS file actions). */
  readonly desktopBridge?: DesktopWorkbench | undefined;
  /** Invoked when a user single-clicks a file or presses Space to open Peek. */
  readonly onPeekFile?: ((target: FilePeekTarget) => void) | undefined;
  /** Invoked when a user pins a file row as a File pane via Enter, double-click, or context menu (Decision 0081, SIGO-432). */
  readonly onOpenAsPane?: ((target: FilePeekTarget) => void) | undefined;
  /** Currently peeked file path, if any. */
  readonly peekPath?: string | null | undefined;
  /** Invoked when Space toggles off the currently peeked file. */
  readonly onClosePeek?: (() => void) | undefined;
}

export function FilesRail({
  open,
  hidden = false,
  onClose,
  keepMounted = false,
  computerOffline = false,
  computerName,
  model: externalModel,
  desktopBridge,
  onPeekFile,
  onOpenAsPane,
  peekPath = null,
  onClosePeek,
}: FilesRailProps) {
  const [internalModel] = useState<FilesTreeModel>(() => createFilesTreeModel());
  const model = externalModel ?? internalModel;
  const [hasOpened, setHasOpened] = useState(open);
  if (open && !hasOpened) {
    setHasOpened(true);
  }
  const [searchRefreshVersion, setSearchRefreshVersion] = useState(0);
  const [contextMenu, setContextMenu] = useState<
    | (FilesTreeContextMenuRequest & {
        readonly terminal?: TerminalPaneTargetHandle | undefined;
        readonly controlSnapshot?: TerminalControlSnapshot | undefined;
      })
    | null
  >(null);
  if (!open && contextMenu) {
    setContextMenu(null);
  }
  const filterInputRef = useRef<HTMLInputElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const queryClient = useQueryClient();
  const workbench = useWorkbench();
  const stores = useWorkbenchStores();
  const focusedTerminal = useFocusedTerminal();
  const focusedRoot = useFocusedRoot();
  const hint = useShortcutHint("toggle-right-panel");

  const effectiveRoot = resolveEffectiveFocusedRoot(focusedRoot, focusedTerminal);

  const targetEnvId = effectiveRoot?.environmentId ?? workbench.environmentId;
  const terminalKey =
    effectiveRoot?.kind === "terminal"
      ? `${effectiveRoot.coreId}:${effectiveRoot.address}`
      : effectiveRoot?.kind === "file"
        ? `file:${effectiveRoot.coreId}:${effectiveRoot.path}`
        : effectiveRoot?.kind === "space"
          ? `space:${effectiveRoot.coreId}:${effectiveRoot.spaceId}`
          : undefined;
  const envClient = computerClient(workbench, targetEnvId);
  const targetEnvironmentKey = environmentKey(envClient.target);
  const isRemoteComputer = envClient.target.via === "relay";
  const channelClient = open ? getFilesChannelClient(envClient) : undefined;

  const { isOffline, refreshToken, savedAt, nowMs, offlineBlockedFile, reportOfflineBlockedFile } =
    useFilesOfflineCoordination({
      open,
      computerOffline,
      environmentId: targetEnvId,
      terminalKey,
      envClient,
      channelClient,
      model,
    });

  const prefetchRef = useRef<FilesPrefetchController | null>(null);
  useFilesRailPrefetch({ open, isOffline, client: channelClient, queryClient, prefetchRef });

  const loaderRoot: FilesFocusedRootTarget | undefined = effectiveRoot
    ? toRootTargetPayload(effectiveRoot)
    : undefined;

  useFilesDirectoryLoader({
    queryClient,
    environmentKey: targetEnvironmentKey,
    rootNamespace: envClient.access ? remoteFilesScope(envClient.access.scope) : targetEnvId,
    enabled: open && !envClient.access?.signal.aborted,
    accessSignal: envClient.access?.signal,
    client: channelClient,
    model,
    offline: isOffline,
    refreshToken,
    focusedRoot: loaderRoot,
    displayMeta: {
      computerName: isRemoteComputer ? computerName : undefined,
      isRemoteComputer,
    },
  });

  const snapshot = useFilesTreeState(
    model,
    useShallow((state: FilesTreeStoreState) => ({
      activeRootKey: state.activeRootKey,
      activeRoot: state.activeRoot,
      computerName: state.computerName,
      isRemoteComputer: state.isRemoteComputer,
      pinned: state.pinned,
      rootLoading: state.rootLoading,
      rootError: state.rootError,
      changedOnly: state.changedOnly,
      changes: state.changes,
      filterOpen: state.filterOpen,
      filterQuery: state.filterQuery,
      filterLoading: state.filterLoading,
      filterTotalMatches: state.filterTotalMatches,
      filterTruncated: state.filterTruncated,
    })),
  );

  useFilesRailData({
    open,
    computerOffline,
    isOffline,
    queryClient,
    environmentKey: targetEnvironmentKey,
    client: channelClient,
    model,
    snapshot,
    refreshToken,
    searchRefreshVersion,
    onSearchRefresh: () => setSearchRefreshVersion((v) => v + 1),
  });

  function focusActiveTreeItem(): void {
    queueMicrotask(() => {
      const target =
        treeRef.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
        treeRef.current?.querySelector<HTMLElement>('[role="treeitem"]');
      target?.focus({ preventScroll: true });
    });
  }

  // The filter narrows the Files tree, so opening it leaves the Changes view; showing Changes closes it.
  function openFilterAndFocus(): void {
    model.setChangedOnly(false);
    if (model.getSnapshot().filterOpen) {
      filterInputRef.current?.focus();
      filterInputRef.current?.select();
      return;
    }
    model.openFilter();
  }

  function closeFilterAndFocusTree(): void {
    model.closeFilter();
    focusActiveTreeItem();
  }

  const targetReference: TerminalReference | undefined = focusedTerminal
    ? {
        environmentId: focusedTerminal.environmentId,
        coreId: focusedTerminal.coreId,
        terminalId: focusedTerminal.address,
      }
    : undefined;
  function openContextMenu(request: FilesTreeContextMenuRequest): void {
    const terminal = getTerminalPaneTarget(stores, targetReference);
    setContextMenu({ ...request, terminal, controlSnapshot: terminal?.getControlSnapshot() });
  }
  const activeRootPath = snapshot.activeRoot?.rootPath;
  const isLocalThisComputer =
    Boolean(desktopBridge?.files) && !isRemoteComputer && !snapshot.activeRoot?.isRemoteMachine;

  const { activateFile, openFileAsPane, insertPathIntoTarget, openInEditor, revealInFinder } =
    useFilesRailActions({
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
    });

  if (!open && !keepMounted) return null;
  if (!hasOpened) {
    return (
      <aside
        aria-label="Files"
        aria-hidden="true"
        hidden={hidden || undefined}
        inert={hidden || undefined}
        className="workbench-right-rail-surface"
        data-slot="files-rail"
      />
    );
  }

  function handleRailKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      event.stopPropagation();
      openFilterAndFocus();
    }
  }

  const showInlineClose = Boolean(onClose) && !keepMounted;

  return (
    <aside
      aria-label="Files"
      aria-hidden={!open || hidden || undefined}
      hidden={hidden || undefined}
      inert={hidden || undefined}
      className="workbench-right-rail-surface"
      data-slot="files-rail"
      onKeyDown={handleRailKeyDown}
    >
      <FilesRailHeader
        showInlineClose={showInlineClose}
        hint={hint}
        snapshot={snapshot}
        model={model}
        onClose={onClose}
        onOpenFilter={openFilterAndFocus}
        onCloseFilter={closeFilterAndFocusTree}
      />

      <FilesRailFilter
        inputRef={filterInputRef}
        snapshot={snapshot}
        model={model}
        onClose={closeFilterAndFocusTree}
        onFocusTree={() => {
          model.moveFocus("first");
          focusActiveTreeItem();
        }}
        onActivateFile={activateFile}
      />

      <FilesRailNotices
        isOffline={isOffline}
        snapshot={snapshot}
        savedAt={savedAt}
        nowMs={nowMs}
        offlineBlockedFile={offlineBlockedFile}
      />

      {!isOffline && snapshot.rootError ? (
        <div role="status" className="files-rail-notice">
          <span className="files-rail-notice-detail">{snapshot.rootError}</span>
        </div>
      ) : snapshot.changedOnly ? (
        <FilesChangesList
          model={model}
          onActivateFile={activateFile}
          onOpenAsPane={onOpenAsPane ? openFileAsPane : undefined}
          onContextMenuEntry={openContextMenu}
          onOpenFilter={openFilterAndFocus}
        />
      ) : (
        <FilesTreeView
          treeRef={treeRef}
          model={model}
          offline={isOffline}
          peekOpen={peekPath !== null}
          peekPath={peekPath}
          onOpenFilter={openFilterAndFocus}
          onCloseFilter={closeFilterAndFocusTree}
          onActivateFile={activateFile}
          onOpenAsPane={onOpenAsPane ? openFileAsPane : undefined}
          onTogglePeekFile={() => {
            onClosePeek?.();
          }}
          onContextMenuEntry={openContextMenu}
          onCopyPathShortcut={(filePath) => {
            const absPath = joinRootAndRelativePath(activeRootPath, filePath) ?? filePath;
            void copyFileText(absPath, "Copied path", desktopBridge);
          }}
          onDragStartFile={(entry, event) => {
            const activeRoot = snapshot.activeRoot;
            if (!activeRoot) return;
            const absPath = joinRootAndRelativePath(activeRoot.rootPath, entry.path);
            startFilesRailDrag(stores, event.dataTransfer, {
              environmentId: targetEnvId,
              rootHandle: activeRoot.handle,
              relativePath: entry.path,
              ...(absPath && { absolutePath: absPath }),
              name: entry.name,
            });
          }}
          onDragEndFile={() => endFilesRailDrag(stores)}
          onHoverFile={(filePath) => {
            if (isOffline) {
              prefetchRef.current?.hoverEnd();
              return;
            }
            const activeRoot = snapshot.activeRoot;
            if (!filePath || !activeRoot) {
              prefetchRef.current?.hoverEnd();
              return;
            }
            prefetchRef.current?.hoverStart({
              environmentKey: targetEnvironmentKey,
              rootHandle: activeRoot.handle,
              path: filePath,
              revision: activeRoot.revision,
            });
          }}
        />
      )}

      {contextMenu && (
        <FilesRailContextMenu
          name={contextMenu.entry.name}
          x={contextMenu.x}
          y={contextMenu.y}
          items={buildFileActionMenuItems({
            surface: "rail",
            entryKind: contextMenu.entry.kind,
            offline: isOffline,
            canOpenLocally:
              isLocalThisComputer &&
              Boolean(joinRootAndRelativePath(activeRootPath, contextMenu.entry.path)),
            canOpenAsPane: Boolean(onOpenAsPane),
            targetTerminalName: contextMenu.terminal?.title,
            canInsertPath: Boolean(contextMenu.terminal),
          })}
          handlers={{
            onPeek: () => activateFile(contextMenu.entry.path),
            onOpenAsPane: onOpenAsPane ? () => openFileAsPane(contextMenu.entry.path) : undefined,
            onInsertPath: () =>
              void insertPathIntoTarget(
                contextMenu.entry.path,
                contextMenu.terminal,
                contextMenu.controlSnapshot,
              ),
            onCopyPath: () => {
              const absPath =
                joinRootAndRelativePath(activeRootPath, contextMenu.entry.path) ??
                contextMenu.entry.path;
              void copyFileText(absPath, "Copied path", desktopBridge);
            },
            onCopyRelativePath: () =>
              void copyFileText(contextMenu.entry.path, "Copied relative path", desktopBridge),
            onOpenInEditor: () => void openInEditor(contextMenu.entry.path),
            onRevealInFinder: () => void revealInFinder(contextMenu.entry.path),
          }}
          onClose={() => setContextMenu(null)}
        />
      )}
    </aside>
  );
}
