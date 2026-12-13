import {
  createFilesPrefetchController,
  createFilesTreeModel,
  formatFilesChangesSummary,
  formatFilesOfflineNoticeDetail,
  type FilesPrefetchController,
  type FilesTreeModel,
  type FilesTreeStoreState,
} from "@sigo/files/client";
import {
  useFilesChanges,
  useFilesDirectoryLoader,
  useFilesSearch,
  useFilesTreeState,
  useShallow,
  useFilesWatch,
  type FilesFocusedRootTarget,
} from "@sigo/files/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { toast } from "../../ui/index.ts";
import { AnimatePresence, m, presence } from "../../ui/motion/index.ts";
import {
  desktopFileActionResultSchema,
  type DesktopWorkbench,
} from "../desktop/desktop-workbench.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { remoteFilesScope } from "../security/access-scopes.ts";
import {
  resolveEffectiveFocusedRoot,
  toRootTargetPayload,
  useFocusedRoot,
} from "../workbench/focused-root.ts";
import { useFocusedTerminal } from "../workbench/focused-terminal.ts";
import { runShortcut, useShortcutHint } from "../workbench/shortcuts.ts";
import { getTerminalPaneTarget } from "../workbench/terminal-pane-targets.ts";
import type { TerminalControlSnapshot } from "../workbench/terminal-session-types.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { useWorkbenchStores } from "../workbench/workbench-stores.tsx";
import { buildFileActionMenuItems, FilesRowContextMenu } from "./file-actions-menu.tsx";
import { filesDiffRootPrefixKey } from "./file-diff-query.ts";
import type { FilePeekTarget } from "./file-peek-state.ts";
import { prefetchFilePreview } from "./file-read-query.ts";
import { copyFileText } from "./file-view-shared.tsx";
import { getFilesChannelClient } from "./files-channel-registry.ts";
import { endFilesRailDrag, startFilesRailDrag } from "./files-drag.ts";
import { FilesFilterBar } from "./files-filter-bar.tsx";
import { useFilesOfflineCoordination } from "./files-offline-state.ts";
import { joinRootAndRelativePath, sendTextToTerminalTarget } from "./files-send-to-terminal.ts";
import { FilesTreeView, type FilesTreeContextMenuRequest } from "./files-tree-view.tsx";
import {
  filesChangesQueryKey,
  invalidateFilesQueriesOnWatchEvent,
  publishFilesWatchEvent,
} from "./files-watch.ts";

// Files rail (Decision 0081, DeskFiles board): flat full-height rail on the right mirroring the left sidebar.
// Follows the focused pane's Files root (Git top-level or cwd outside a repository), preserves independent
// per-root expansion/selection/scroll, supports pinning, and shows the Computer name only for remote computers.

function PanelRightIcon() {
  return (
    <svg
      width={17}
      height={17}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      aria-hidden="true"
    >
      <rect x="2" y="3" width="12" height="10" rx="2" />
      <path d="M10 3v10" />
    </svg>
  );
}

function FilterIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="7" cy="7" r="4.2" />
      <path d="M10.2 10.2L13.5 13.5" />
    </svg>
  );
}

function ChangedOnlyIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <rect x="3" y="2" width="10" height="12" rx="2" />
      <path d="M8 4.8v3.4M6.3 6.5h3.4M6.3 11h3.4" />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 2.5h4l-.5 4 2 2.5h-7l2-2.5zM8 9v4.5" />
    </svg>
  );
}

/** Persistent top-right Files rail toggle anchor pinned at the shell root (mirrors left sidebar toggle); runs the `toggle-files` Command. */
export function FilesRailToggleButton({ open }: { readonly open: boolean }) {
  const stores = useWorkbenchStores();
  const hint = useShortcutHint("toggle-files");
  const label = open ? "Hide files" : "Show files";
  return (
    <button
      type="button"
      data-files-toggle=""
      data-active={open || undefined}
      aria-label={label}
      aria-pressed={open}
      title={hint ? `Files ${hint}` : "Files"}
      onClick={() => runShortcut("toggle-files", stores)}
      className="files-icon-btn"
    >
      <PanelRightIcon />
    </button>
  );
}

export interface FilesRailProps {
  readonly open: boolean;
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
  const hint = useShortcutHint("toggle-files");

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
  const channelClient = open ? getFilesChannelClient(envClient, desktopBridge) : undefined;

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
  useEffect(() => {
    if (!open || !channelClient || isOffline) {
      prefetchRef.current?.dispose();
      prefetchRef.current = null;
      return;
    }
    const controller = createFilesPrefetchController({
      onPrefetch: (target, windowBytes, signal) =>
        prefetchFilePreview(queryClient, channelClient, target, windowBytes, signal),
    });
    prefetchRef.current = controller;
    return () => {
      controller.dispose();
      if (prefetchRef.current === controller) {
        prefetchRef.current = null;
      }
    };
  }, [open, channelClient, isOffline, queryClient]);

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

  useFilesWatch({
    queryClient,
    environmentKey: targetEnvironmentKey,
    enabled: open && !computerOffline,
    client: channelClient,
    model,
    rootKey: snapshot.activeRootKey,
    rootHandle: snapshot.activeRoot?.handle,
    refreshToken,
    onWatchEvent: (event) => {
      invalidateFilesQueriesOnWatchEvent(queryClient, targetEnvironmentKey, event);
      if (
        model.getSnapshot().filterOpen &&
        (event.gitMetaChanged ||
          event.overflow ||
          event.files.some((f) => f.kind === "create" || f.kind === "delete"))
      ) {
        setSearchRefreshVersion((v) => v + 1);
      }
      publishFilesWatchEvent(targetEnvironmentKey, event);
    },
  });

  useFilesChanges({
    enabled: open && !computerOffline,
    client: channelClient,
    model,
    rootKey: snapshot.activeRootKey,
    rootHandle: snapshot.activeRoot?.handle,
    refreshToken,
    onSnapshot: (changesSnapshot) => {
      queryClient.setQueryData(
        filesChangesQueryKey(targetEnvironmentKey, changesSnapshot.root),
        changesSnapshot,
      );
      void queryClient.invalidateQueries({
        queryKey: filesDiffRootPrefixKey(targetEnvironmentKey, changesSnapshot.root),
      });
    },
  });

  useFilesSearch({
    queryClient,
    environmentKey: targetEnvironmentKey,
    enabled: open && !isOffline && !snapshot.activeRoot?.isRemoteMachine,
    client: channelClient,
    model,
    rootKey: snapshot.activeRootKey,
    rootHandle: snapshot.activeRoot?.handle,
    refreshVersion: searchRefreshVersion,
  });

  if (!open && !keepMounted) return null;
  if (!hasOpened) {
    return (
      <aside
        aria-label="Files"
        aria-hidden="true"
        className="workbench-files-rail"
        data-slot="files-rail"
      />
    );
  }

  function focusActiveTreeItem(): void {
    queueMicrotask(() => {
      const target =
        treeRef.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
        treeRef.current?.querySelector<HTMLElement>('[role="treeitem"]');
      target?.focus({ preventScroll: true });
    });
  }

  function openFilterAndFocus(): void {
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
      computerName,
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

  const targetReference: TerminalReference | undefined = focusedTerminal
    ? {
        environmentId: focusedTerminal.environmentId,
        coreId: focusedTerminal.coreId,
        address: focusedTerminal.address,
      }
    : undefined;
  const targetTerminalHandle = getTerminalPaneTarget(stores, targetReference);
  const targetTerminalName =
    focusedTerminal?.title ?? targetTerminalHandle?.title ?? focusedTerminal?.address;
  const activeRootPath = snapshot.activeRoot?.rootPath;
  const isLocalThisComputer =
    Boolean(desktopBridge?.files) && !isRemoteComputer && !snapshot.activeRoot?.isRemoteMachine;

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

  const rootName = snapshot.activeRoot?.name ?? (snapshot.rootLoading ? "Loading…" : "No folder");
  const detailParts: string[] = [];
  if (snapshot.activeRoot?.branch) detailParts.push(snapshot.activeRoot.branch);
  if (snapshot.isRemoteComputer && snapshot.computerName) {
    detailParts.push(snapshot.computerName);
  }
  const rootDetail = detailParts.join(" · ");
  const changesSummary =
    snapshot.changedOnly && snapshot.changes?.isGitRepo
      ? formatFilesChangesSummary(snapshot.changes.summary)
      : null;

  const showInlineClose = Boolean(onClose) && !keepMounted;

  return (
    <aside
      aria-label="Files"
      aria-hidden={!open || undefined}
      className="workbench-files-rail"
      data-slot="files-rail"
      onKeyDown={handleRailKeyDown}
    >
      <header className="files-rail-header" data-inline-toggle={showInlineClose || undefined}>
        <h2 className="files-rail-title">Files</h2>
        <span className="files-rail-spacer" />
        <div className="files-rail-actions">
          <button
            type="button"
            data-files-filter-toggle=""
            aria-label="Filter files"
            aria-pressed={snapshot.filterOpen}
            title="Filter files /"
            onClick={() => {
              if (snapshot.filterOpen) closeFilterAndFocusTree();
              else openFilterAndFocus();
            }}
            className="files-icon-btn"
            data-active={snapshot.filterOpen || undefined}
          >
            <FilterIcon />
          </button>
          <button
            type="button"
            data-files-changed-toggle=""
            aria-label="Show changed files only"
            aria-pressed={snapshot.changedOnly}
            title="Changed files only"
            onClick={() => model.toggleChangedOnly()}
            className="files-icon-btn"
            data-active={snapshot.changedOnly || undefined}
          >
            <ChangedOnlyIcon />
          </button>
          {showInlineClose && onClose && (
            <button
              type="button"
              data-files-toggle=""
              aria-label="Hide files"
              aria-pressed={true}
              title={hint ? `Files ${hint}` : "Files"}
              onClick={onClose}
              className="files-icon-btn"
              data-active="true"
            >
              <PanelRightIcon />
            </button>
          )}
        </div>
      </header>

      <div className="files-root-row" data-slot="files-root-row">
        <span className="files-root-name" title={rootName}>
          {rootName}
        </span>
        <span className="files-root-detail" title={rootDetail || undefined}>
          {rootDetail}
        </span>
        <button
          type="button"
          data-files-pin=""
          aria-label="Keep this folder"
          aria-pressed={snapshot.pinned}
          title={
            snapshot.pinned
              ? "Pinned to this folder. Click to follow the focused pane."
              : "Follows the focused pane. Click to keep this folder."
          }
          onClick={() => model.togglePin()}
          className="files-pin-btn"
          data-active={snapshot.pinned || undefined}
        >
          <PinIcon />
        </button>
      </div>

      <AnimatePresence initial={false}>
        {snapshot.filterOpen && (
          <m.div key="files-filter" {...presence.collapse} className="flex-none overflow-hidden">
            <FilesFilterBar
              inputRef={filterInputRef}
              query={snapshot.filterQuery}
              loading={snapshot.filterLoading}
              totalMatches={snapshot.filterTotalMatches}
              truncated={snapshot.filterTruncated}
              onChangeQuery={(nextQuery) => model.setFilterQuery(nextQuery)}
              onClose={closeFilterAndFocusTree}
              onFocusTree={() => {
                model.moveFocus("first");
                focusActiveTreeItem();
              }}
              onSubmit={() => {
                const current = model.getSnapshot();
                const targetRow =
                  current.rows.find(
                    (row): row is Extract<(typeof current.rows)[number], { kind: "entry" }> =>
                      row.kind === "entry" &&
                      row.entry.kind !== "dir" &&
                      (current.focusedPath === null || row.entry.path === current.focusedPath),
                  ) ??
                  current.rows.find(
                    (row): row is Extract<(typeof current.rows)[number], { kind: "entry" }> =>
                      row.kind === "entry" && row.entry.kind !== "dir",
                  );
                if (targetRow) {
                  model.select(targetRow.entry.path);
                  activateFile(targetRow.entry.path);
                }
              }}
            />
          </m.div>
        )}
      </AnimatePresence>

      {changesSummary && (
        <p className="files-changes-summary" data-slot="files-changes-summary">
          <span>{changesSummary.text}</span>
          <span className="files-changes-added">{changesSummary.added}</span>
          <span className="files-changes-removed">{changesSummary.removed}</span>
        </p>
      )}

      {isOffline && (
        <div role="status" className="files-rail-notice" data-slot="files-offline-notice">
          <span className="files-rail-notice-title">Computer offline</span>
          <span className="files-rail-notice-detail">
            {formatFilesOfflineNoticeDetail(savedAt, nowMs)}
          </span>
          {offlineBlockedFile && (
            <span className="files-rail-notice-detail" data-slot="files-offline-blocked">
              Cannot open {offlineBlockedFile} while offline.
            </span>
          )}
        </div>
      )}

      {!isOffline && snapshot.changes?.unavailable && !snapshot.rootError && (
        <div role="status" className="files-rail-notice" data-slot="files-changes-unavailable">
          <span className="files-rail-notice-detail">Changes unavailable</span>
        </div>
      )}

      {!isOffline && snapshot.rootError ? (
        <div role="status" className="files-rail-notice">
          <span className="files-rail-notice-detail">{snapshot.rootError}</span>
        </div>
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
          onContextMenuEntry={(request) => {
            setContextMenu({
              ...request,
              controlSnapshot: targetTerminalHandle?.getControlSnapshot(),
            });
          }}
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
        <FilesRowContextMenu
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
            targetTerminalName,
            canInsertPath: Boolean(targetTerminalHandle),
          })}
          handlers={{
            onPeek: () => activateFile(contextMenu.entry.path),
            onOpenAsPane: onOpenAsPane ? () => openFileAsPane(contextMenu.entry.path) : undefined,
            onInsertPath: () =>
              void insertPathIntoTarget(contextMenu.entry.path, contextMenu.controlSnapshot),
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
