import { filesEnvironmentKey } from "@sigo/files/client";
import type { FilesAgentWrite, FilesChangeEntry, FilesChangesSnapshot } from "@sigo/files/contract";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type PointerEventHandler } from "react";

import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { environmentKey } from "../environment/environment-api.ts";
import { useComputerClient } from "../workbench/workbench-context.ts";
import { useWorkbenchStores } from "../workbench/workbench-stores.tsx";
import { useLiveFileAgentWrite } from "./file-agent-write.ts";
import { filesDiffRootPrefixKey, useFileDiff } from "./file-diff-query.ts";
import { FileDiffView } from "./file-diff-view.tsx";
import {
  filePathBasename,
  requestOpenFilePeek,
  type FilePaneDiffRenderer,
} from "./file-pane-requests.ts";
import { FilePaneView } from "./file-pane-view.tsx";
import { useFileRead, type FileReadViewState } from "./file-read-query.ts";
import { copyFileText } from "./file-view-shared.tsx";
import { getFilesChannelClient } from "./files-channel-registry.ts";
import {
  filesChangesQueryKey,
  invalidateFilesQueriesOnWatchEvent,
  publishFilesWatchEvent,
  refreshFilesAfterWatchReconnect,
  subscribeFilesWatchEvents,
} from "./files-watch.ts";
import type { SyntaxHighlightClient } from "./syntax-highlight-client.ts";

export interface FilePaneCardProps {
  readonly environmentId: string;
  readonly coreId: string;
  readonly absolutePath: string;
  readonly focused: boolean;
  readonly solo?: boolean | undefined;
  readonly visible: boolean;
  readonly expanded: boolean;
  readonly zoomDisabled: boolean;
  readonly closeDisabled: boolean;
  readonly draggable?: boolean | undefined;
  readonly dragging?: boolean | undefined;
  readonly onHeaderPointerDown?: PointerEventHandler<HTMLElement> | undefined;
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
  readonly justWrittenRanges?: readonly import("@sigo/code-view").LineRange[] | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
}) {
  const envClient = useComputerClient(environmentId);
  const channelClient = getFilesChannelClient(envClient);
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
  solo = false,
  visible,
  expanded,
  zoomDisabled,
  closeDisabled,
  draggable = false,
  dragging = false,
  onHeaderPointerDown,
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
  const channelClient = getFilesChannelClient(envClient);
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
      solo={solo}
      expanded={expanded}
      zoomDisabled={zoomDisabled}
      closeDisabled={closeDisabled}
      draggable={draggable}
      dragging={dragging}
      onHeaderPointerDown={onHeaderPointerDown}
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
