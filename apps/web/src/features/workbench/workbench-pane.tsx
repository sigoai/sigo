import { chatAgentName } from "@sigo/conversations/headless";
import { chatFileSearch, chatImageRead } from "@sigo/files/client";
import { formatTerminalId, type ControlHolder } from "@sigo/terminals/contract";
import { useMutation } from "@tanstack/react-query";
import { memo, type ReactNode } from "react";

import { PaneCard } from "../../ui/index.ts";
import { useChatActivity } from "../conversations/chat-activity.ts";
import { PaneChatBody } from "../conversations/pane-chat.tsx";
import { useChatRequest } from "../conversations/use-chat-request.ts";
import { useChatUsage } from "../conversations/use-chat-usage.ts";
import { usePaneChat } from "../conversations/use-pane-chat.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { rerunTerminal } from "../environment/environment-api.ts";
import { useEnvironmentTerminal } from "../environment/environment-terminal-store.ts";
import { getFilesChannelClient } from "../files/files-channel-registry.ts";
import { TerminalFileUploadFeedback } from "../files/terminal-file-upload-feedback.tsx";
import { useTerminalFileUpload } from "../files/use-terminal-file-upload.ts";
import { inboxTerminalKey } from "../inbox/inbox-visible-order.ts";
import { tabKey } from "./canvas-stage.ts";
import { useCoreLink } from "./core-link.ts";
import { isMachineTargetOffline, machineTargetLoss } from "./machine-target-status.ts";
import { PaneAttentionBar, PaneExitBar } from "./pane-chrome.tsx";
import { usePaneInbox } from "./pane-inbox.ts";
import { PaneContextMenu, PaneMenuButton, type PaneMenuProps } from "./pane-menu.tsx";
import { agentLabel } from "./pane-status.ts";
import { TerminalObserver, type TerminalChrome } from "./terminal-observer.tsx";
import {
  getTerminalPaneTarget,
  useActiveFilesDrag,
  useIsSendTargetHighlighted,
} from "./terminal-pane-targets.ts";
import { useRuntimeOwned, useRuntimeSlot } from "./terminal-runtime/use-terminal-runtime.ts";
import { useNow } from "./use-now.ts";
import { isDraggableHeaderTarget } from "./use-pane-drag.ts";
import { usePaneFontSize } from "./use-pane-font-size.ts";
import { useComputerClient } from "./workbench-context.ts";
import { useChatFileOpener } from "./workbench-pane-chat-files.ts";
import { usePaneFileDrop } from "./workbench-pane-file-drop.ts";
import type { WorkbenchPaneProps } from "./workbench-pane-types.ts";
import type { PanePosition } from "./workbench-position.ts";
import { useWorkbenchStores } from "./workbench-stores.tsx";
import { worktreeInfoAt } from "./worktree-rows.ts";

// One terminal Pane card (SIGO-461): subscribes only to its own terminal, chat, inbox, and font state, so
// panel updates for focus, drag, or zoom do not re-enter sibling panes.

// Wrapped in `memo` with primitive/stable props and `PaneActions` routing (SIGO-461): React Compiler memoizes inside a component only
// and cannot prevent `LayoutTree.renderPane` from re-entering sibling panes when `WorkbenchTabPanel` re-renders for focus, drag, or zoom updates.
export const WorkbenchPane = memo(function WorkbenchPane({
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
  solo = false,
  visible,
  computerActive,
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
}: WorkbenchPaneProps) {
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
  const font = usePaneFontSize(`${viewportKey}:font`);
  // Process has exited (DeskStatePanes): keep the screen and show exit code, Rerun, and Close pane in the footer.
  const exited = entry?.state === "finished" && !!address;
  const coreLink = useCoreLink();
  const machineOffline = isMachineTargetOffline(machine);
  const now = useNow(presented && machineOffline);
  const targetLoss = machineTargetLoss(machine, now, actions.refreshTerminals);
  const lost = Boolean(targetLoss);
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
    live && computerActive,
    reported?.agent,
    entry?.chatHook === true,
    `${viewportKey}:view`,
  );
  const chatRequest = useChatRequest(
    client,
    reported,
    attention,
    chat.view === "chat",
    chat.conversation.status === "open" ? chat.conversation.entries : undefined,
    chat.answer,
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
  const openChatFile = useChatFileOpener({
    client,
    desktopBridge,
    reference,
    computerName: coreLink.computerName || undefined,
    title: () => title,
    stores,
    cwd: () => reported?.cwd ?? undefined,
  });
  const fileDrop = usePaneFileDrop({
    live,
    stores,
    reference,
    terminalView: chat.view,
    activeFilesDrag,
    getPathForFile,
    desktopBridge,
    fileUpload,
    computerName: computerName ?? undefined,
    title,
    onFocus: () => actions.focus(paneId),
  });
  const { railDrop, showingFileDropOverlay } = fileDrop;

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
    ...(address && { terminalId: formatTerminalId(address, machine?.name) }),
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
          solo={solo}
          status={exited ? "exited" : (reported?.group ?? "idle")}
          pingKey={address ? inboxTerminalKey(reference) : undefined}
          title={title}
          agent={agent}
          meta={offline ? (targetLoss?.name ?? "") : (chrome?.otherInput ?? baseMeta)}
          metaText={offline ? (targetLoss?.name ?? "") : (chrome?.otherInputText ?? baseMeta)}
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
          onDragEnter={(event) => fileDrop.handlers.onDragEnter(event)}
          onDragOver={(event) => fileDrop.handlers.onDragOver(event)}
          onDragLeave={() => fileDrop.handlers.onDragLeave()}
          onDrop={(event) => fileDrop.handlers.onDrop(event)}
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
              offlineEntries={chat.offlineEntries}
              connecting={chat.connecting}
              request={chatRequest}
              activity={chatActivity}
              files={{
                open: openChatFile,
                // The Files client is fetched on the first search, not on every render of the pane.
                search: (query, signal) =>
                  chatFileSearch(
                    getFilesChannelClient(client),
                    reference,
                    reported?.cwd ?? undefined,
                  )(query, signal),
                images: {
                  computer: `${reference.environmentId}\0${reference.coreId}`,
                  read: (path, signal) =>
                    chatImageRead(getFilesChannelClient(client), reference)(path, signal),
                },
              }}
              agent={chat}
              agentName={chatAgentName(reported?.agent)}
              agentApp={reported?.agent}
              // shortcut: the full cwd, not `~`-relative (the pane has no home dir); pass it here when the pane gets one.
              where={
                [reported?.cwd ?? entry?.cwd, worktreeInfo?.branch].filter(Boolean).join(" · ") ||
                undefined
              }
              usage={chatUsage}
              draftKey={JSON.stringify([environmentId, coreId, address])}
              onTerminal={chat.openTerminal}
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
                    fileDrop.startFileUpload(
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
                {fileDrop.fileDropOver === "observing"
                  ? "Take control to insert"
                  : fileDrop.fileDropOver === "upload"
                    ? `Upload to ${computerName} and insert path`
                    : `Insert path into ${title}`}
              </span>
              {fileDrop.fileDropOver !== "observing" && (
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
      paneFont={font}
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
      cardSolo={solo}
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
