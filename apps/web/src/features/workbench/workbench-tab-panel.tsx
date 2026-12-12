import { chatAgentName, chatPermission, chatQuestion } from "@sigo/conversations/headless";
import type { RepositoryProjection } from "@sigo/environment/contract";
import { chatFileSearch, chatImageRead } from "@sigo/files/client";
import {
  isFilePane,
  isTerminalPane,
  type LayoutNode,
  type MovePaneTarget,
} from "@sigo/layout/contract";
import type { ControlHolder, TerminalDirectory } from "@sigo/terminals/contract";
import { useMutation } from "@tanstack/react-query";
import {
  memo,
  use,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";

import { PaneCard, toast, type ChatToolOpen } from "../../ui/index.ts";
import { useChatActivity } from "../conversations/chat-activity.ts";
import { PaneChatBody } from "../conversations/pane-chat.tsx";
import { useChatRequest } from "../conversations/use-chat-request.ts";
import { useChatUsage } from "../conversations/use-chat-usage.ts";
import { usePaneChat } from "../conversations/use-pane-chat.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { rerunTerminal } from "../environment/environment-api.ts";
import { useEnvironmentTerminal } from "../environment/environment-terminal-store.ts";
import { insertDesktopFileDrop } from "../files/desktop-file-drop.ts";
import { FilePaneCard, UnknownPaneCard } from "../files/file-pane-card.tsx";
import { requestOpenFilePeek } from "../files/file-pane-requests.ts";
import { getFilesChannelClient } from "../files/files-channel-registry.ts";
import {
  endFilesRailDrag,
  hasFilesRailDragData,
  readFilesRailDropPayload,
} from "../files/files-drag.ts";
import { sendTextToTerminalTarget } from "../files/files-send-to-terminal.ts";
import { containsFilePathControlCharacter } from "../files/local-file-drop.ts";
import { createTerminalFileLinkAction } from "../files/terminal-file-links.ts";
import { TerminalFileUploadFeedback } from "../files/terminal-file-upload-feedback.tsx";
import { readTerminalUploadDrop, type TerminalUploadItem } from "../files/terminal-file-upload.ts";
import { useTerminalFileUpload } from "../files/use-terminal-file-upload.ts";
import { inboxTerminalKey } from "../inbox/inbox-visible-order.ts";
import { tabKey, type CanvasStage } from "./canvas-stage.ts";
import { useCoreLink } from "./core-link.ts";
import {
  findPane,
  focusedDivider,
  LayoutTree,
  type DividerTarget,
  type SplitPreview,
  type SplitResize,
} from "./layout-tree.tsx";
import { isMachineTargetOffline, machineTargetLoss } from "./machine-target-status.ts";
import { PaneAttentionBar, PaneExitBar } from "./pane-chrome.tsx";
import { PaneDragOverlay } from "./pane-drag-overlay.tsx";
import { usePaneInbox } from "./pane-inbox.ts";
import { PaneContextMenu, PaneMenuButton, type PaneMenuProps } from "./pane-menu.tsx";
import { agentLabel } from "./pane-status.ts";
import { paneTerminals } from "./tab-status.ts";
import { TerminalObserver, type TerminalChrome } from "./terminal-observer.tsx";
import {
  getTerminalPaneTarget,
  terminalTargetKey,
  type TerminalPaneTargetHandle,
  useActiveFilesDrag,
  useIsSendTargetHighlighted,
} from "./terminal-pane-targets.ts";
import { useRuntimeOwned, useRuntimeSlot } from "./terminal-runtime/use-terminal-runtime.ts";
import type { TerminalControlSnapshot } from "./terminal-session-types.ts";
import { countPanelCommit } from "./terminal-test-hooks.ts";
import { useNow } from "./use-now.ts";
import { isDraggableHeaderTarget, usePaneDrag, type PaneDragController } from "./use-pane-drag.ts";
import { usePaneFontSize } from "./use-pane-font-size.ts";
import { WindowSceneRole } from "./window-scene.ts";
import { useComputerClient } from "./workbench-context.ts";
import type { PanePosition } from "./workbench-position.ts";
import { useWorkbenchStores } from "./workbench-stores.tsx";
import { worktreeInfoAt } from "./worktree-rows.ts";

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
  /** Pane drag-to-rearrange disabled for this computer (e.g. older Companion rejected `move-pane`). */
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
            if (isFilePane(node)) {
              const filePath = node.content?.file?.path ?? "";
              return (
                <FilePaneCard
                  key={`file:${environmentId}:${coreId}:${tab.id}:${node.id}:${filePath}:${recoveries}:${machineRecoveries}`}
                  environmentId={environmentId}
                  coreId={coreId}
                  absolutePath={filePath}
                  focused={focused === node.id}
                  visible={live}
                  expanded={expanded === node.id}
                  zoomDisabled={!canZoom}
                  closeDisabled={disabled}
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
              return (
                <UnknownPaneCard
                  key={`unknown:${environmentId}:${coreId}:${tab.id}:${node.id}`}
                  title={node.title}
                  focused={focused === node.id}
                  expanded={expanded === node.id}
                  zoomDisabled={!canZoom}
                  closeDisabled={disabled}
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
                expanded={expanded === node.id}
                zoomDisabled={!canZoom}
                canDrag={canDrag}
                dragging={drag.active?.paneId === node.id}
                onStartDrag={drag.startDrag}
                resizeVisible={visible && !expanded}
                resizeDisabled={!adjustable || !focusedDivider(root, node.id)}
                visible={live}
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

// Wrapped in `memo` with primitive/stable props and `PaneActions` routing (SIGO-461): React Compiler memoizes inside a component only
// and cannot prevent `LayoutTree.renderPane` from re-entering sibling panes when `WorkbenchTabPanel` re-renders for focus, drag, or zoom updates.
const WorkbenchPane = memo(function WorkbenchPane({
  viewportKey,
  root,
  node,
  environmentId,
  coreId,
  address,
  spaceId,
  tabId,
  machine,
  machineRecoveries,
  repository,
  focused,
  visible,
  presented,
  expanded,
  zoomDisabled,
  canDrag,
  dragging,
  onStartDrag,
  resizeVisible,
  resizeDisabled,
  closeDisabled,
  actions,
}: {
  viewportKey: string;
  root: LayoutNode;
  node: LayoutNode;
  environmentId: string;
  coreId: string;
  address: string;
  spaceId: string;
  tabId: string;
  /** Passed only when the Pane belongs to an `hc machine` target, for single-target disconnect isolation and independent recovery reattach. */
  machine: Machine | undefined;
  machineRecoveries: number;
  /** Projection of the current Space's repository; supplies Worktree for the subtitle and upcoming F5 data. */
  repository: RepositoryProjection | undefined;
  focused: boolean;
  visible: boolean;
  presented: boolean;
  expanded: boolean;
  zoomDisabled: boolean;
  canDrag: boolean;
  dragging: boolean;
  onStartDrag: PaneDragController["startDrag"];
  resizeVisible: boolean;
  resizeDisabled: boolean;
  closeDisabled: boolean;
  actions: PaneActions;
}) {
  const paneId = node.id;
  const reference = { environmentId, coreId, address };
  const pane: PanePosition = { spaceId, tabId, paneId };
  // Terminal session owned by the workbench runtime (ADR-0049): this card adopts it while its Tab is shown.
  const runtimeOwned = useRuntimeOwned();
  const runtimeSession = useRuntimeSlot({ tab: tabKey(spaceId, tabId), pane: paneId });
  const client = useComputerClient(environmentId);
  const entry = useEnvironmentTerminal(client, coreId, address);
  const live = entry?.state === "live" && !!address;
  const stores = useWorkbenchStores();
  const activeFilesDrag = useActiveFilesDrag();
  const sendTargetHighlighted = useIsSendTargetHighlighted(paneId, live ? reference : undefined);
  const [fileDropOver, setFileDropOver] = useState<
    "rail" | "local" | "upload" | "observing" | null
  >(null);
  const dragDepthRef = useRef(0);
  const fileDragTarget = useRef<
    | {
        handle: TerminalPaneTargetHandle;
        control: TerminalControlSnapshot;
        attached: (() => boolean) | undefined;
      }
    | undefined
  >(undefined);
  const font = usePaneFontSize(`${viewportKey}:font`, live && visible && focused);
  // Process has exited (DeskStatePanes): keep the screen and show exit code, Rerun, and Close pane in the footer.
  const exited = entry?.state === "finished" && !!address;
  const coreLink = useCoreLink();
  const machineOffline = isMachineTargetOffline(machine);
  const now = useNow(presented && machineOffline);
  const targetLoss = machineTargetLoss(machine, now, actions.refreshTerminals);
  const lost = Boolean(coreLink.computer) || Boolean(targetLoss);
  const rerun = useMutation({
    mutationFn: () => rerunTerminal(client, reference),
    // New terminal is written into layout by Environment: re-reading layout swaps the Pane to the new terminal (remounted via key), and refreshes the directory too.
    onSuccess: () => {
      actions.refreshLayout();
      actions.refreshTerminals();
    },
  });
  // Inbox entry: titlebar status icon, agent name, and Needs-you bar come from here; subscribes only to this terminal.
  const { entry: reported, attention } = usePaneInbox(reference);
  const chat = usePaneChat(
    client,
    reference,
    live,
    reported?.agent,
    entry?.chatHook === true,
    `${viewportKey}:view`,
  );
  const chatRequest = useChatRequest(
    client,
    reported,
    attention,
    chat.view === "chat",
    chat.conversation.status === "open"
      ? chatPermission(chat.conversation.entries, reported?.message)
      : undefined,
    chat.conversation.status === "open" ? chatQuestion(chat.conversation.entries) : undefined,
  );
  const chatActivity = useChatActivity(
    reported,
    chat.conversation.status === "open" ? chat.conversation.entries : [],
    chat.view === "chat",
  );
  const chatUsage = useChatUsage(client, coreId, reported?.agent, chat.view === "chat");
  // Reported terminals use the foreground cwd from Inbox (tracks cd); regular terminals fall back to cwd from the directory.
  const worktreeInfo = worktreeInfoAt(repository, reported?.cwd ?? entry?.cwd);
  const metaParts = [agentLabel(reported?.agent ?? null), worktreeInfo?.name];
  if (worktreeInfo?.branch && worktreeInfo.branch !== worktreeInfo.name)
    metaParts.push(worktreeInfo.branch);
  const baseMeta = metaParts.filter((part): part is string => Boolean(part)).join(" · ");
  const title = node.title || reported?.title || entry?.name || entry?.title || address || "Pane";
  const desktopBridge = useDesktopBridge();
  const localFilePaths = client.target.via === "local" && !machine && !address.includes("/");
  const getPathForFile =
    live && localFilePaths && chat.view === "terminal" ? desktopBridge?.getPathForFile : undefined;
  const fileUpload = useTerminalFileUpload();
  const uploadComputer = machine?.name ?? address.split("/").at(0) ?? "Remote machine";
  const computerName =
    machine || address.includes("/") ? uploadComputer : (coreLink.computerName ?? "this computer");
  const railDrop = live && fileDropOver === "rail" ? activeFilesDrag : null;
  const showingFileDropOverlay =
    Boolean(railDrop) ||
    (live && chat.view === "terminal" && fileDropOver !== null && fileDropOver !== "rail");
  // Chat's Open file / Open diff take the terminal's own file-link path, resolved on the terminal's computer.
  const openChatFile = (open: ChatToolOpen) => {
    const cwd = reported?.cwd;
    const file = open.file.startsWith("/")
      ? open.file
      : cwd && `${cwd.replace(/\/$/, "")}/${open.file}`;
    if (!file) return;
    const openLink = createTerminalFileLinkAction({
      client,
      desktopBridge,
      reference,
      computerName: coreLink.computerName,
      terminalTitle: () => title,
      openPeek: (target) =>
        requestOpenFilePeek(stores, open.diff ? { ...target, defaultView: "diff" } : target),
    });
    const link = {
      target: { kind: "path", value: file },
      row: 0,
      startCol: 0,
      endCol: 0,
    } as const;
    void openLink("open", open.line ? { ...link, line: open.line } : link).then((opened) => {
      if (!opened) toast.error("That file is not on this computer anymore");
    });
  };
  const onFocus = () => actions.focus(paneId);
  const onToggleExpand = () => actions.toggleZoom(paneId);
  const onSplit = (direction: "right" | "down") => actions.split(direction, paneId);
  const onClose = () => actions.close(paneId);
  const onEnd = () => actions.end(paneId);
  const onViewers = (viewers: readonly ControlHolder[]) => actions.viewers(paneId, viewers);
  const resize = resizeVisible
    ? {
        disabled: resizeDisabled,
        onStart: () => actions.startResize(root, paneId),
      }
    : undefined;
  const menu: PaneMenuProps = {
    expanded,
    zoomDisabled,
    onToggleExpand,
    split: { disabled: closeDisabled, onSplit },
    ...(resize && { resize }),
    ...(live && { font }),
    ...(node.type === "block" && {
      close: { disabled: closeDisabled, onClose },
      end: { disabled: closeDisabled || !address, onEnd },
    }),
    ...(live && {
      view: {
        current: chat.view,
        chatAvailable: chat.available,
        reason: chat.reason,
        onView: chat.setView,
      },
    }),
  };
  function fileDragKind(dataTransfer: DataTransfer): "rail" | "local" | "upload" | undefined {
    if (!live) return undefined;
    if (hasFilesRailDragData(stores, dataTransfer)) return "rail";
    if (chat.view === "terminal" && dataTransfer.types.includes("Files"))
      return getPathForFile ? "local" : "upload";
    return undefined;
  }

  function showFileDrag(kind: "rail" | "local" | "upload", dataTransfer: DataTransfer): void {
    const handle = kind === "rail" ? undefined : getTerminalPaneTarget(stores, reference);
    const control = handle?.getControlSnapshot();
    if (!fileDragTarget.current && handle && control)
      fileDragTarget.current = { handle, control, attached: handle.captureAttachment?.() };
    const observing =
      kind !== "rail" &&
      (control?.owner === "other" || fileDragTarget.current?.control.owner === "other");
    dataTransfer.dropEffect = observing ? "none" : "copy";
    setFileDropOver(observing ? "observing" : kind);
  }

  function resetFileDrag(): void {
    dragDepthRef.current = 0;
    fileDragTarget.current = undefined;
    setFileDropOver(null);
  }

  function handleFileDragEnter(event: DragEvent<HTMLElement>): void {
    const kind = fileDragKind(event.dataTransfer);
    if (!kind) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    showFileDrag(kind, event.dataTransfer);
  }

  function handleFileDragOver(event: DragEvent<HTMLElement>): void {
    const kind = fileDragKind(event.dataTransfer);
    if (!kind) return;
    event.preventDefault();
    showFileDrag(kind, event.dataTransfer);
  }

  function handleFileDragLeave(): void {
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) resetFileDrag();
  }

  function startFileUpload(
    items: readonly TerminalUploadItem[],
    handle: TerminalPaneTargetHandle | undefined,
    expected: TerminalControlSnapshot | undefined,
  ) {
    fileUpload.start(items, handle, expected, computerName, () => {
      onFocus();
      handle?.focus();
    });
  }

  function handleFileDrop(event: DragEvent<HTMLElement>): void {
    const dragTarget = fileDragTarget.current;
    resetFileDrag();
    if (!live) return;
    const handle = getTerminalPaneTarget(stores, reference);
    const payload = readFilesRailDropPayload(stores, event.dataTransfer);
    if (payload) {
      event.preventDefault();
      endFilesRailDrag(stores);
      sendDroppedPath(
        handle,
        payload.relativePath,
        payload.controlSnapshots.get(terminalTargetKey(reference)),
      );
      return;
    }
    if (chat.view !== "terminal" || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    if (dragTarget && (dragTarget.handle !== handle || dragTarget.attached?.() === false)) {
      toast.error("File drop unavailable");
      return;
    }
    const expectedControl = dragTarget?.control ?? handle?.getControlSnapshot();
    if (!fileUpload.canStart()) return;
    const items = readTerminalUploadDrop(event.dataTransfer);
    if (!getPathForFile) {
      startFileUpload(items, handle, expectedControl);
      return;
    }
    if (expectedControl?.owner === "other") return;
    try {
      const files = Array.from(event.dataTransfer.files);
      const paths = files.map(getPathForFile);
      if (
        paths.some(containsFilePathControlCharacter) ||
        files.some((file) => containsFilePathControlCharacter(file.name))
      ) {
        toast.error("File drop unavailable");
        return;
      }
      if (paths.length && paths.every((path) => path === "")) {
        startFileUpload(items, handle, expectedControl);
        return;
      }
      void insertDesktopFileDrop({
        files,
        paths,
        handle,
        expected: expectedControl,
        title,
        focus: () => {
          onFocus();
          handle?.focus();
        },
        stageScreenshot: (file, request) =>
          desktopBridge?.files?.stageScreenshot?.(file, reference, request),
        cancelScreenshot: (request) => desktopBridge?.files?.cancelScreenshot?.(request),
      });
    } catch {
      // The native bridge can reject a File without a supported backing object.
      toast.error("File drop unavailable");
    }
  }

  function sendDroppedPath(
    handle: TerminalPaneTargetHandle | undefined,
    text: string,
    expectedControl: TerminalControlSnapshot | undefined,
  ): void {
    if (!handle) {
      toast.error(`Could not insert path into ${title}.`);
      return;
    }
    void sendTextToTerminalTarget(handle, text, {
      ...(expectedControl && { expectedControl }),
    }).then((outcome) => {
      if (outcome.status === "sent") {
        onFocus();
        handle.focus();
      } else if (outcome.status === "aborted" && outcome.reason === "taken_over") {
        const who = outcome.holderName ?? "Another device";
        toast.error(`${who} just took control of ${title}. Nothing was sent.`);
      } else if (outcome.status === "unknown") {
        toast.error("Insert outcome unknown. Check the terminal before retrying.");
      } else {
        toast.error(`Could not insert path into ${title}.`);
      }
    });
  }

  // Single-row header (aligned with Herdr App): agent mark, title, subtitle, status icon, control hint, and Pane menu on the far right; Terminal | Chat sits inside the menu.
  const agent = reported ? (agentLabel(reported.agent) ?? "agent") : null;
  function frame(chrome: TerminalChrome | undefined, content: ReactNode) {
    const offline = !exited && lost && Boolean(chrome?.footer);
    const paneDraggable = canDrag && !offline;
    return (
      <PaneContextMenu {...menu}>
        <PaneCard
          className="layout-pane"
          // Footer bar kind: stage borrows chrome insets from a matching appearance for never-shown background Panes so reserved sizes stay accurate (SIGO-296).
          data-pane-chrome={
            exited ? "exit" : chrome?.footer ? "footer" : attention ? "attention" : ""
          }
          data-file-drop-active={showingFileDropOverlay || undefined}
          data-send-target={sendTargetHighlighted || undefined}
          focused={focused}
          status={exited ? "exited" : (reported?.group ?? "idle")}
          pingKey={address ? inboxTerminalKey(reference) : undefined}
          title={title}
          agent={agent}
          meta={
            offline
              ? (targetLoss?.name ?? coreLink.computer?.name ?? "")
              : (chrome?.otherInput ?? baseMeta)
          }
          metaText={
            offline
              ? (targetLoss?.name ?? coreLink.computer?.name ?? "")
              : (chrome?.otherInputText ?? baseMeta)
          }
          caption={chrome?.caption}
          grid={chrome?.gridSize}
          offline={offline}
          draggable={paneDraggable}
          dragging={dragging}
          onHeaderPointerDown={
            paneDraggable
              ? (event) => onStartDrag(event, node.id, { title, agent }, onFocus)
              : undefined
          }
          // When the Pane menu closes, Radix returns focus to the trigger button; that is not the user focusing this Pane and would otherwise pull focus back after clicking another Pane.
          onFocusCapture={(event) => {
            if (!isPaneMenuTrigger(event.target)) onFocus();
          }}
          // Defer focus when pressing on a draggable title-bar region: < 4px movement focuses on release, >= 4px drags without moving focus or taking control (Decision 0082, ADR-0016).
          onPointerDownCapture={(event) => {
            if (paneDraggable && event.button === 0 && isDraggableHeaderTarget(event.target))
              return;
            onFocus();
          }}
          onDragEnter={handleFileDragEnter}
          onDragOver={handleFileDragOver}
          onDragLeave={handleFileDragLeave}
          onDrop={handleFileDrop}
          actions={
            (chrome?.grid || chrome?.control) && (
              <>
                {chrome?.grid}
                {chrome?.control}
              </>
            )
          }
          menu={<PaneMenuButton {...menu} />}
          view={chat.view}
          chatAvailable={chat.available}
          onView={chat.setView}
          chat={
            <PaneChatBody
              state={chat.conversation}
              request={chatRequest}
              activity={chatActivity}
              files={{
                open: openChatFile,
                // The Files client is fetched on the first search, not on every render of the pane.
                search: (query, signal) =>
                  chatFileSearch(
                    getFilesChannelClient(client, desktopBridge),
                    reference,
                    reported?.cwd ?? undefined,
                  )(query, signal),
                images: {
                  computer: `${reference.environmentId}\0${reference.coreId}`,
                  read: (path, signal) =>
                    chatImageRead(getFilesChannelClient(client, desktopBridge), reference)(
                      path,
                      signal,
                    ),
                },
              }}
              agent={chat}
              agentName={chatAgentName(reported?.agent)}
              usage={chatUsage}
              onTerminal={() => chat.setView("terminal")}
              onRetry={chat.retry}
            />
          }
          notice={
            <>
              {chat.view === "terminal" && fileUpload.state && (
                <TerminalFileUploadFeedback
                  state={fileUpload.state}
                  onCancel={fileUpload.cancel}
                  onClose={fileUpload.close}
                  onView={() => getTerminalPaneTarget(stores, reference)?.focus()}
                  onChoose={(files) => {
                    const target = getTerminalPaneTarget(stores, reference);
                    startFileUpload(
                      Array.from(files, (file) => ({ kind: "file", file })),
                      target,
                      target?.getControlSnapshot(),
                    );
                  }}
                />
              )}
              {chrome?.banner}
            </>
          }
          footer={
            exited ? (
              <PaneExitBar
                code={entry.exitCode ?? null}
                at={entry.finishedAt ?? null}
                rerunning={rerun.isPending}
                rerunError={rerun.isError}
                onRerun={() => rerun.mutate()}
                closeDisabled={closeDisabled}
                onClose={onClose}
                presented={presented}
              />
            ) : (
              chrome?.footer ||
              // In Chat the request card carries the wait, so the reply bar steps aside (PaneCard `footer`).
              (attention && !chatRequest.request && (
                <PaneAttentionBar {...attention} presented={presented} />
              ))
            )
          }
        >
          {content}
          {showingFileDropOverlay && (
            <div
              role="region"
              aria-label="Release to send file"
              data-slot="pane-file-drop"
              className="pane-file-drop-overlay"
            >
              <svg
                width={28}
                height={28}
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.6}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="pane-file-drop-icon"
              >
                <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M4 15v4h16v-4" />
              </svg>
              <span className="pane-file-drop-title">
                {fileDropOver === "observing"
                  ? "Take control to insert"
                  : fileDropOver === "upload"
                    ? `Upload to ${computerName} and insert path`
                    : `Insert path into ${title}`}
              </span>
              {fileDropOver !== "observing" && (
                <span className="pane-file-drop-detail">
                  {railDrop
                    ? `${railDrop.relativePath} · will not press Enter automatically`
                    : "Won't press Enter"}
                </span>
              )}
            </div>
          )}
          {sendTargetHighlighted && !showingFileDropOverlay && (
            <div
              aria-hidden="true"
              data-slot="pane-send-target"
              className="pane-send-target-frame"
            />
          )}
        </PaneCard>
      </PaneContextMenu>
    );
  }
  return live || exited ? (
    <TerminalObserver
      viewportKey={viewportKey}
      paneFontSize={font.size}
      reference={reference}
      title={title}
      inboxEntry={reported}
      onConnectionEnd={coreLink.probeEnvironment ?? actions.refreshTerminals}
      frame={frame}
      localFilePaths={localFilePaths}
      onPasteFiles={(items, target, expected) =>
        fileUpload.start(items, target, expected, computerName)
      }
      cardFocused={focused}
      visible={visible}
      presented={presented}
      exited={exited}
      pane={pane}
      onViewers={onViewers}
      targetLoss={targetLoss}
      recovered={Boolean(machine && machineRecoveries > 0)}
      runtime={runtimeOwned ? { session: runtimeSession } : undefined}
    />
  ) : (
    frame(
      undefined,
      <p role="status">{address ? `Terminal unavailable (${address})` : "Empty pane"}</p>,
    )
  );
});

function isPaneMenuTrigger(target: EventTarget) {
  return target instanceof Element && target.closest("[data-pane-menu]") !== null;
}

/** Card spacing tier (decision 0022): tighten gaps above 4 Panes to preserve column count; a single Pane is still a card. */
function paneDensity(count: number): "cards" | "dense" {
  return count > 4 ? "dense" : "cards";
}

/** All Pane ids in the layout tree (depth-first). */
export function paneIds(node: LayoutNode): string[] {
  if (node.type === "row" || node.type === "column") return (node.children ?? []).flatMap(paneIds);
  return [node.id];
}
