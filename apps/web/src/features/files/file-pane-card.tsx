import { isMarkdownPath, type LineRange } from "@sigo/code-view";
import { filesEnvironmentKey } from "@sigo/files/client";
import type { FilesAgentWrite, FilesChangeEntry, FilesChangesSnapshot } from "@sigo/files/contract";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Copy,
  Maximize2,
  Minimize2,
  Move,
  SquareSplitHorizontal,
  SquareSplitVertical,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { environmentKey } from "../environment/environment-api.ts";
import { useComputerClient } from "../workbench/workbench-context.ts";
import { useWorkbenchStores } from "../workbench/workbench-stores.tsx";
import { CodeLineViewer } from "./code-line-viewer.tsx";
import { useLiveFileAgentWrite } from "./file-agent-write.ts";
import { filesDiffRootPrefixKey, useFileDiff } from "./file-diff-query.ts";
import { FileDiffView } from "./file-diff-view.tsx";
import {
  filePathBasename,
  requestOpenFilePeek,
  type FilePaneDiffRenderer,
} from "./file-pane-requests.ts";
import { formatFileSize, useFileRead, type FileReadViewState } from "./file-read-query.ts";
import {
  computeFileStatusStrip,
  copyFileText,
  FileBlobImageViewer,
  FileLoadingSkeleton,
  FileViewModeTabs,
  type FileStatusStrip,
} from "./file-view-shared.tsx";
import { getFilesChannelClient } from "./files-channel-registry.ts";
import {
  filesChangesQueryKey,
  invalidateFilesQueriesOnWatchEvent,
  publishFilesWatchEvent,
  refreshFilesAfterWatchReconnect,
  subscribeFilesWatchEvents,
} from "./files-watch.ts";
import { MarkdownPreview } from "./markdown-preview.tsx";
import type { SyntaxHighlightClient } from "./syntax-highlight-client.ts";

// File pane card inside the shared layout (ADR-0039, Decisions 0021, 0025, 0081, FilePeek `pane` board, SIGO-432):
// uses the pane card shell with no tabs and no browsing history; header shows filename, root/branch meta,
// working-tree `+N −M` stats, `File | Diff` (or `Preview | Source` / `Preview | Source | Diff` for Markdown) switch,
// live agent-write tinting/status strip, and pane actions. Clicking Markdown links opens them in Peek without mutating the pane.

export type FilePaneMode = "file" | "diff";
export type FilePaneMarkdownMode = "preview" | "source";

function FilePaneHeaderIcon() {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinejoin="round"
      aria-hidden="true"
      className="file-pane-icon"
    >
      <path d="M4 2.5h5l3 3V13a.5.5 0 01-.5.5h-7A.5.5 0 014 13z" />
      <path d="M9 2.5v3h3" />
    </svg>
  );
}

function PaneActionsDotsIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.1" />
      <circle cx="8" cy="8" r="1.1" />
      <circle cx="12.5" cy="8" r="1.1" />
    </svg>
  );
}

function isPaneMenuTrigger(target: EventTarget): boolean {
  return target instanceof Element && target.closest("[data-pane-menu]") !== null;
}

function keepFocusElsewhere(event: Event): void {
  const active = document.activeElement;
  if (active && active !== document.body) event.preventDefault();
}

function diffStatsAriaLabel(added: number, removed: number): string {
  const addedLabel = added === 1 ? "1 line added" : `${added} lines added`;
  return `${addedLabel}, ${removed} removed`;
}

interface FilePaneMenuProps {
  readonly expanded: boolean;
  readonly zoomDisabled: boolean;
  readonly closeDisabled: boolean;
  readonly resize?: { readonly disabled: boolean; readonly onStart: () => void } | undefined;
  readonly onToggleExpand: () => void;
  readonly onSplit?: ((direction: "right" | "down") => void) | undefined;
  readonly onCopyPath?: (() => void) | undefined;
  readonly onCopyRelativePath?: (() => void) | undefined;
  readonly onClose: () => void;
}

const DROPDOWN_PARTS = {
  Item: DropdownMenuItem,
  Separator: DropdownMenuSeparator,
};

const CONTEXT_PARTS = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
};

function FilePaneMenuItems({
  parts,
  expanded,
  zoomDisabled,
  closeDisabled,
  resize,
  onToggleExpand,
  onSplit,
  onCopyPath,
  onCopyRelativePath,
  onClose,
}: FilePaneMenuProps & { readonly parts: typeof DROPDOWN_PARTS | typeof CONTEXT_PARTS }) {
  const { Item, Separator } = parts;
  return (
    <>
      {onSplit && (
        <>
          <Item disabled={closeDisabled} onSelect={() => onSplit("right")}>
            <SquareSplitHorizontal aria-hidden="true" />
            Split right
          </Item>
          <Item disabled={closeDisabled} onSelect={() => onSplit("down")}>
            <SquareSplitVertical aria-hidden="true" />
            Split down
          </Item>
          <Separator />
        </>
      )}
      <Item disabled={zoomDisabled} onSelect={onToggleExpand}>
        {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
        {expanded ? "Restore split" : "Zoom pane"}
      </Item>
      {resize && (
        <Item disabled={resize.disabled} onSelect={resize.onStart}>
          <Move aria-hidden="true" />
          Resize pane
        </Item>
      )}
      {(onCopyPath || onCopyRelativePath) && (
        <>
          <Separator />
          {onCopyPath && (
            <Item onSelect={() => onCopyPath()}>
              <Copy aria-hidden="true" />
              Copy path
            </Item>
          )}
          {onCopyRelativePath && (
            <Item onSelect={() => onCopyRelativePath()}>
              <Copy aria-hidden="true" />
              Copy relative path
            </Item>
          )}
        </>
      )}
      <Separator />
      <Item disabled={closeDisabled} onSelect={onClose}>
        <X aria-hidden="true" />
        Close pane
      </Item>
    </>
  );
}

export interface FilePaneViewProps {
  readonly absolutePath: string;
  readonly path: string;
  readonly rootName: string;
  readonly branch?: string | null | undefined;
  readonly readState: FileReadViewState;
  readonly change?: FilesChangeEntry | undefined;
  readonly focused: boolean;
  readonly expanded: boolean;
  readonly zoomDisabled: boolean;
  readonly closeDisabled: boolean;
  readonly resize?: { readonly disabled: boolean; readonly onStart: () => void } | undefined;
  readonly onFocus: () => void;
  readonly onToggleExpand: () => void;
  readonly onSplit?: ((direction: "right" | "down") => void) | undefined;
  readonly onClose: () => void;
  readonly onOpenFileLink?: ((targetPath: string) => void) | undefined;
  readonly onCopyPath?: (() => void) | undefined;
  readonly onCopyRelativePath?: (() => void) | undefined;
  /** Optional Diff view slot (SIGO-428 `FileDiffView` integration point). */
  readonly renderDiffContent?: FilePaneDiffRenderer | undefined;
  readonly diffContext?:
    | {
        readonly environmentId: string;
        readonly rootHandle: string;
        readonly revision: number;
      }
    | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
  /** Optional live agent-write status strip override (SIGO-430). */
  readonly statusStrip?: FileStatusStrip | undefined;
  /** Optional live agent just-written line ranges (SIGO-430). */
  readonly justWrittenRanges?: readonly LineRange[] | undefined;
  readonly defaultMode?: FilePaneMode | undefined;
  readonly nowMs?: number | undefined;
}

/** Pure presentational File pane card (FilePeek `pane` board, Decisions 0021, 0025, 0081). */
export function FilePaneView({
  absolutePath,
  path,
  rootName,
  branch,
  readState,
  change,
  focused,
  expanded,
  zoomDisabled,
  closeDisabled,
  resize,
  onFocus,
  onToggleExpand,
  onSplit,
  onClose,
  onOpenFileLink,
  onCopyPath,
  onCopyRelativePath,
  renderDiffContent,
  diffContext,
  highlightClient,
  statusStrip: statusStripOverride,
  justWrittenRanges,
  defaultMode = "file",
  nowMs,
}: FilePaneViewProps) {
  const [viewModeState, setViewModeState] = useState<{
    readonly key: string;
    readonly mode: FilePaneMode;
  } | null>(null);
  const [markdownModeState, setMarkdownModeState] = useState<{
    readonly key: string;
    readonly mode: FilePaneMarkdownMode;
  } | null>(null);

  const name = filePathBasename(path || absolutePath);
  const metaParts = [rootName, branch].filter((part): part is string => Boolean(part));
  const metaText = metaParts.join(" · ");

  const isGone = readState.status === "gone";
  const isTextReady =
    (readState.status === "ready" || readState.status === "gone") &&
    readState.document.meta.kind === "text";
  const isTruncated = Boolean(readState.meta?.truncated);
  const isMarkdownReady =
    readState.status === "ready" &&
    readState.document.meta.kind === "text" &&
    !isTruncated &&
    isMarkdownPath(path);

  const addedCount = change?.added ?? 0;
  const removedCount = change?.removed ?? 0;
  const hasDiffStats = addedCount > 0 || removedCount > 0;
  const canShowDiffToggle =
    isTextReady &&
    !isTruncated &&
    !isGone &&
    (change !== undefined || readState.meta?.gitState !== null);

  const mode: FilePaneMode =
    canShowDiffToggle && viewModeState?.key === absolutePath ? viewModeState.mode : defaultMode;
  const markdownMode: FilePaneMarkdownMode =
    markdownModeState?.key === absolutePath ? markdownModeState.mode : "preview";

  const statusStrip = computeFileStatusStrip(readState, statusStripOverride, nowMs);

  const menuProps: FilePaneMenuProps = {
    expanded,
    zoomDisabled,
    closeDisabled,
    resize,
    onToggleExpand,
    onSplit,
    onCopyPath,
    onCopyRelativePath,
    onClose,
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <section
          aria-label={`${name} file pane`}
          data-slot="file-pane-card"
          data-focused={focused}
          data-file-path={absolutePath}
          className="layout-pane file-pane-card"
          onFocusCapture={(event) => {
            if (!isPaneMenuTrigger(event.target)) onFocus();
          }}
          onPointerDownCapture={onFocus}
        >
          <header data-slot="file-pane-head" className="file-pane-head">
            <FilePaneHeaderIcon />
            <h2 className="file-pane-name" data-gone={isGone || undefined} title={absolutePath}>
              {name}
            </h2>
            <span className="file-pane-meta" title={metaText || undefined}>
              {metaText}
            </span>
            {hasDiffStats && (
              <span
                aria-label={diffStatsAriaLabel(addedCount, removedCount)}
                className="file-pane-diff-stats"
                data-slot="file-pane-diff-stats"
              >
                <span className="file-pane-diff-added">+{addedCount}</span>
                <span className="file-pane-diff-removed">{"\u2212" + String(removedCount)}</span>
              </span>
            )}
            <FileViewModeTabs
              dataSlot="file-pane-view-tabs"
              isMarkdownReady={isMarkdownReady}
              canShowDiff={canShowDiffToggle}
              isDiffActive={mode === "diff" && canShowDiffToggle}
              markdownMode={markdownMode}
              onSelectFile={() => setViewModeState({ key: absolutePath, mode: "file" })}
              onSelectDiff={() => setViewModeState({ key: absolutePath, mode: "diff" })}
              onSelectMarkdownMode={(next) =>
                setMarkdownModeState({ key: absolutePath, mode: next })
              }
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Pane actions"
                  data-pane-menu=""
                  className="file-pane-actions-btn"
                >
                  <PaneActionsDotsIcon />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onCloseAutoFocus={keepFocusElsewhere}>
                <FilePaneMenuItems parts={DROPDOWN_PARTS} {...menuProps} />
              </DropdownMenuContent>
            </DropdownMenu>
          </header>

          {statusStrip && (
            <p role="status" className="file-peek-strip" data-slot="file-pane-strip">
              {statusStrip.live && <span aria-hidden="true" className="file-peek-strip-live-dot" />}
              <span className="file-peek-strip-text">{statusStrip.text}</span>
              {statusStrip.right && (
                <span className="file-peek-strip-right">{statusStrip.right}</span>
              )}
            </p>
          )}

          <div className="file-pane-body">
            {readState.status === "loading" && (
              <FileLoadingSkeleton dataSlot="file-pane-loading" barCount={10} />
            )}

            {readState.status === "error" && (
              <div role="status" className="file-pane-placeholder" data-slot="file-pane-error">
                <span className="file-pane-placeholder-title">{readState.error.message}</span>
                <span className="file-pane-placeholder-detail">{absolutePath}</span>
              </div>
            )}

            {(readState.status === "ready" || readState.status === "gone") &&
              readState.document.meta.kind === "binary" && (
                <div role="status" className="file-pane-placeholder" data-slot="file-pane-binary">
                  <span className="file-pane-placeholder-title">Binary file, no preview</span>
                  <span className="file-pane-placeholder-detail">
                    {name} · {formatFileSize(readState.document.meta.size)}
                  </span>
                </div>
              )}

            {(readState.status === "ready" || readState.status === "gone") &&
              readState.document.meta.kind === "image" && (
                <FileBlobImageViewer
                  key={`${absolutePath}:${readState.document.readAt}`}
                  name={name}
                  document={readState.document}
                  dataSlot="file-pane-image"
                />
              )}

            {isTextReady &&
              (mode === "diff" && canShowDiffToggle ? (
                renderDiffContent && diffContext ? (
                  renderDiffContent({
                    environmentId: diffContext.environmentId,
                    rootHandle: diffContext.rootHandle,
                    path,
                    revision: diffContext.revision,
                    change,
                    justWrittenRanges,
                    highlightClient,
                  })
                ) : (
                  <div
                    role="status"
                    className="file-pane-placeholder"
                    data-slot="file-pane-diff-fallback"
                  >
                    <span className="file-pane-placeholder-title">Diff view unavailable</span>
                    <span className="file-pane-placeholder-detail">
                      Switch back to File view to read the current file contents.
                    </span>
                  </div>
                )
              ) : isMarkdownReady && markdownMode === "preview" ? (
                <MarkdownPreview
                  path={path}
                  text={readState.document.text ?? ""}
                  sensitive={readState.document.meta.sensitive}
                  onOpenFileLink={onOpenFileLink}
                  highlightClient={highlightClient}
                />
              ) : (
                <CodeLineViewer
                  path={path}
                  text={readState.document.text ?? ""}
                  lines={readState.document.lines ?? []}
                  gone={isGone}
                  sensitive={readState.document.meta.sensitive}
                  justWrittenRanges={justWrittenRanges}
                  highlightClient={highlightClient}
                />
              ))}
          </div>
        </section>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <FilePaneMenuItems parts={CONTEXT_PARTS} {...menuProps} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

export interface FilePaneCardProps {
  readonly environmentId: string;
  readonly coreId: string;
  readonly absolutePath: string;
  readonly focused: boolean;
  readonly visible: boolean;
  readonly expanded: boolean;
  readonly zoomDisabled: boolean;
  readonly closeDisabled: boolean;
  readonly resize?: { readonly disabled: boolean; readonly onStart: () => void } | undefined;
  readonly onFocus: () => void;
  readonly onToggleExpand: () => void;
  readonly onSplit?: ((direction: "right" | "down") => void) | undefined;
  readonly onClose: () => void;
  /** Optional Diff view slot override (SIGO-428 integration point). */
  readonly renderDiffContent?: FilePaneDiffRenderer | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
}

function FilePaneConnectedDiffView({
  environmentId,
  rootHandle,
  path,
  revision,
  fileText,
  sensitive,
  justWrittenRanges,
  highlightClient,
}: {
  readonly environmentId: string;
  readonly rootHandle: string;
  readonly path: string;
  readonly revision: number;
  readonly fileText?: string | null | undefined;
  readonly sensitive?: boolean | undefined;
  readonly justWrittenRanges?: readonly LineRange[] | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
}) {
  const envClient = useComputerClient(environmentId);
  const desktopBridge = useDesktopBridge();
  const channelClient = getFilesChannelClient(envClient, desktopBridge);
  const diffState = useFileDiff({
    enabled: true,
    client: channelClient,
    environmentKey: environmentKey(envClient.target),
    rootHandle,
    path,
    revision,
    priority: "pane",
  });
  return (
    <FileDiffView
      path={path}
      diffState={diffState}
      fileText={fileText}
      sensitive={sensitive}
      justWrittenRanges={justWrittenRanges}
      highlightClient={highlightClient}
    />
  );
}

/** Connected workbench File pane: resolves absolute path via Files channel, watches live changes, and opens links in Peek. */
export function FilePaneCard({
  environmentId,
  coreId,
  absolutePath,
  focused,
  visible,
  expanded,
  zoomDisabled,
  closeDisabled,
  resize,
  onFocus,
  onToggleExpand,
  onSplit,
  onClose,
  renderDiffContent,
  highlightClient,
}: FilePaneCardProps) {
  const stores = useWorkbenchStores();
  const envClient = useComputerClient(environmentId);
  const desktopBridge = useDesktopBridge();
  const channelClient = getFilesChannelClient(envClient, desktopBridge);
  const queryClient = useQueryClient();
  const targetEnvironmentKey = environmentKey(envClient.target);
  const [paneAgentWrite, setPaneAgentWrite] = useState<{
    readonly key: string;
    readonly write: FilesAgentWrite | undefined;
  } | null>(null);

  const rootQuery = useQuery({
    queryKey: filesEnvironmentKey(targetEnvironmentKey, "pane-root", coreId, absolutePath),
    enabled: absolutePath.length > 0,
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const opened = await channelClient.openRootForFile?.(
        { environmentId, coreId, path: absolutePath },
        { priority: "pane", signal },
      );
      if (!opened) {
        throw new Error("Files channel does not support opening files by path.");
      }
      return opened;
    },
  });

  const resolvedRoot = rootQuery.data?.root;
  const relativePath = rootQuery.data?.relativePath ?? "";
  const paneFileKey = `${targetEnvironmentKey}\0${resolvedRoot?.handle ?? ""}\0${relativePath}`;

  const readState = useFileRead({
    enabled: Boolean(resolvedRoot && relativePath),
    client: channelClient,
    environmentKey: targetEnvironmentKey,
    rootHandle: resolvedRoot?.handle ?? "",
    path: relativePath,
    revision: resolvedRoot?.revision ?? 1,
    priority: "pane",
  });

  // Track open file for remote machine 2 s polling while this File pane is visible.
  useEffect(() => {
    if (!visible || !resolvedRoot || !relativePath) return;
    return channelClient.trackOpenFile?.(resolvedRoot.handle, relativePath);
  }, [visible, channelClient, resolvedRoot, relativePath]);

  // Also observe published watch events from FilesRail / other panes so agent-write marks stay synchronized.
  useEffect(() => {
    if (!visible || !resolvedRoot || !relativePath) return;
    return subscribeFilesWatchEvents(targetEnvironmentKey, resolvedRoot.handle, (event) => {
      if (event.agentWrites !== undefined) {
        const matched = event.agentWrites.find((item) => item.path === relativePath);
        setPaneAgentWrite({ key: paneFileKey, write: matched });
      }
    });
  }, [visible, targetEnvironmentKey, resolvedRoot, relativePath, paneFileKey]);

  // Keep live file updates, agent-write marks, and working-tree `+N −M` stats fresh even when the Files rail is closed.
  useEffect(() => {
    if (!visible || !resolvedRoot) return;
    const controller = new AbortController();
    let unsubWatch: (() => void) | undefined;
    let unsubChanges: (() => void) | undefined;

    void channelClient
      .watchRoot(
        resolvedRoot.handle,
        (event) => {
          invalidateFilesQueriesOnWatchEvent(queryClient, targetEnvironmentKey, event);
          publishFilesWatchEvent(targetEnvironmentKey, event);
        },
        {
          signal: controller.signal,
          onReconnect: () => {
            refreshFilesAfterWatchReconnect(queryClient, targetEnvironmentKey, resolvedRoot.handle);
          },
        },
      )
      .then((unsub) => {
        if (controller.signal.aborted) unsub();
        else unsubWatch = unsub;
      })
      .catch(() => {
        // Watch errors degrade cleanly without crashing the File pane.
      });

    void channelClient
      .watchChanges(
        resolvedRoot.handle,
        (snapshot) => {
          if (controller.signal.aborted) return;
          queryClient.setQueryData(
            filesChangesQueryKey(targetEnvironmentKey, snapshot.root),
            snapshot,
          );
          void queryClient.invalidateQueries({
            queryKey: filesDiffRootPrefixKey(targetEnvironmentKey, snapshot.root),
          });
        },
        { signal: controller.signal },
      )
      .then((unsub) => {
        if (controller.signal.aborted) unsub();
        else unsubChanges = unsub;
      })
      .catch(() => {
        // Changes tracking errors degrade cleanly without hiding file content.
      });

    return () => {
      controller.abort();
      unsubWatch?.();
      unsubChanges?.();
    };
  }, [visible, resolvedRoot, channelClient, queryClient, targetEnvironmentKey]);

  const effectiveReadState: FileReadViewState = rootQuery.isError
    ? {
        status: "error",
        meta: undefined,
        document: undefined,
        error: {
          code: "unavailable",
          message:
            rootQuery.error instanceof Error ? rootQuery.error.message : "Could not open file.",
        },
      }
    : !resolvedRoot
      ? { status: "loading", meta: undefined, document: undefined, error: undefined }
      : readState;

  const liveWrite = useLiveFileAgentWrite({
    environmentId,
    rootHandle: resolvedRoot?.handle ?? "",
    path: relativePath,
    readState: effectiveReadState,
    fallbackAgentWrite: paneAgentWrite?.key === paneFileKey ? paneAgentWrite.write : undefined,
  });

  const { data: fileChange } = useQuery<FilesChangesSnapshot, Error, FilesChangeEntry | undefined>({
    queryKey: filesChangesQueryKey(targetEnvironmentKey, resolvedRoot?.handle ?? ""),
    queryFn: skipToken,
    select: (snapshot) => snapshot.entries.find((entry) => entry.path === relativePath),
  });

  const effectiveDiffRenderer: FilePaneDiffRenderer =
    renderDiffContent ??
    ((diffProps) => (
      <FilePaneConnectedDiffView
        environmentId={diffProps.environmentId}
        rootHandle={diffProps.rootHandle}
        path={diffProps.path}
        revision={diffProps.revision}
        fileText={
          effectiveReadState.status === "ready" ? effectiveReadState.document.text : undefined
        }
        sensitive={
          effectiveReadState.status === "ready"
            ? effectiveReadState.document.meta.sensitive
            : undefined
        }
        justWrittenRanges={diffProps.justWrittenRanges}
        highlightClient={diffProps.highlightClient}
      />
    ));

  return (
    <FilePaneView
      absolutePath={absolutePath}
      path={relativePath || filePathBasename(absolutePath)}
      rootName={resolvedRoot?.name ?? ""}
      branch={resolvedRoot?.branch}
      readState={effectiveReadState}
      change={fileChange}
      focused={focused}
      expanded={expanded}
      zoomDisabled={zoomDisabled}
      closeDisabled={closeDisabled}
      resize={resize}
      onFocus={onFocus}
      onToggleExpand={onToggleExpand}
      onSplit={onSplit}
      onClose={onClose}
      onCopyPath={() => void copyFileText(absolutePath, "Copied path", desktopBridge)}
      onCopyRelativePath={
        relativePath
          ? () => void copyFileText(relativePath, "Copied relative path", desktopBridge)
          : undefined
      }
      onOpenFileLink={
        resolvedRoot
          ? (targetPath) => {
              requestOpenFilePeek(stores, {
                environmentId,
                rootHandle: resolvedRoot.handle,
                rootName: resolvedRoot.name,
                rootPath: resolvedRoot.rootPath,
                path: targetPath,
                revision: resolvedRoot.revision,
                isRemoteComputer: envClient.target.via === "relay" || resolvedRoot.isRemoteMachine,
                origin: "rail",
              });
            }
          : undefined
      }
      renderDiffContent={effectiveDiffRenderer}
      diffContext={
        resolvedRoot
          ? {
              environmentId,
              rootHandle: resolvedRoot.handle,
              revision: resolvedRoot.revision,
            }
          : undefined
      }
      statusStrip={liveWrite.statusStrip}
      justWrittenRanges={
        liveWrite.justWrittenRanges.length > 0 ? liveWrite.justWrittenRanges : undefined
      }
      highlightClient={highlightClient}
    />
  );
}

export interface UnknownPaneCardProps {
  readonly title?: string | null | undefined;
  readonly focused: boolean;
  readonly expanded: boolean;
  readonly zoomDisabled: boolean;
  readonly closeDisabled: boolean;
  readonly resize?: { readonly disabled: boolean; readonly onStart: () => void } | undefined;
  readonly onFocus: () => void;
  readonly onToggleExpand: () => void;
  readonly onClose?: (() => void) | undefined;
}

/** Non-destructive placeholder card for unknown/unsupported layout block content kinds (ADR-0039, SIGO-432). */
export function UnknownPaneCard({
  title,
  focused,
  expanded,
  zoomDisabled,
  closeDisabled,
  resize,
  onFocus,
  onToggleExpand,
  onClose,
}: UnknownPaneCardProps) {
  const heading = title?.trim() || "Unsupported pane";
  return (
    <section
      aria-label={heading}
      data-slot="unknown-pane-card"
      data-focused={focused}
      className="layout-pane file-pane-card"
      onFocusCapture={(event) => {
        if (!isPaneMenuTrigger(event.target)) onFocus();
      }}
      onPointerDownCapture={onFocus}
    >
      <header data-slot="file-pane-head" className="file-pane-head">
        <FilePaneHeaderIcon />
        <h2 className="file-pane-name">{heading}</h2>
        <span className="file-pane-meta" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label="Pane actions"
              data-pane-menu=""
              className="file-pane-actions-btn"
            >
              <PaneActionsDotsIcon />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onCloseAutoFocus={keepFocusElsewhere}>
            <DropdownMenuItem disabled={zoomDisabled} onSelect={onToggleExpand}>
              {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
              {expanded ? "Restore split" : "Zoom pane"}
            </DropdownMenuItem>
            {resize && (
              <DropdownMenuItem disabled={resize.disabled} onSelect={resize.onStart}>
                <Move aria-hidden="true" />
                Resize pane
              </DropdownMenuItem>
            )}
            {onClose && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={closeDisabled} onSelect={onClose}>
                  <X aria-hidden="true" />
                  Close pane
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <div className="file-pane-body">
        <div role="status" className="file-pane-placeholder">
          <span className="file-pane-placeholder-title">Unsupported pane</span>
          <span className="file-pane-placeholder-detail">
            This version of Sigo cannot display this pane. Its layout position is preserved.
          </span>
        </div>
      </div>
    </section>
  );
}
