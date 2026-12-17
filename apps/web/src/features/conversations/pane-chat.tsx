import type { ConversationState } from "@sigo/conversations/client";
import type {
  ConversationEntry,
  ConversationNeedsTerminalReason,
  ConversationUnavailableReason,
} from "@sigo/conversations/contract";
import {
  CHAT_CONFIG_FAILURE_COPY,
  CHAT_IMAGE_FAILURE_COPY,
  CHAT_NEEDS_TERMINAL_COPY,
  CHAT_NEEDS_TERMINAL_TITLE,
  CHAT_SEND_FAILURE_COPY,
  CHAT_STOP_FAILURE_COPY,
  CHAT_UNAVAILABLE_COPY,
  chatStep,
  chatViewStatus,
  toChatEntries,
  useAgentSettings,
  useAgentSuggestion,
} from "@sigo/conversations/headless";
import type { ReadChatImage } from "@sigo/files/client";
import { terminalImageTypeSchema } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";
import { SquareTerminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  Button,
  ChatThread,
  toast,
  type ChatActivity,
  type ChatHandBack,
  type ChatThreadProps,
  type ChatToolOpen,
  type ChatUsage,
  type SearchChatFiles,
} from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { copyText } from "../files/file-view-shared.tsx";
import { MarkdownContent } from "../files/markdown-preview.tsx";
import { ChatDraftGuardDialog } from "./chat-draft-guard-dialog.tsx";
import { HighlightedToolLines } from "./chat-tool-lines.tsx";
import type { ChatRequestState } from "./use-chat-request.ts";
import type { usePaneChatView } from "./use-pane-chat-view.ts";
// Type only: use-pane-chat imports this module's copy at runtime.
import type { ChatImageUpload, PaneChat } from "./use-pane-chat.ts";

export function chatUnavailableCopy(reason: ConversationUnavailableReason): string {
  return CHAT_UNAVAILABLE_COPY[reason];
}

/** Uploads a composer image; resolves with its quoted path, or explains why not and resolves with nothing. */
async function attachImage(
  upload: ChatImageUpload,
  image: Blob,
  signal: AbortSignal,
): Promise<string | undefined> {
  const type = terminalImageTypeSchema.safeParse(image.type);
  const outcome = type.success
    ? await upload({ type: type.data, bytes: new Uint8Array(await image.arrayBuffer()) }, signal)
    : "invalid";
  if (typeof outcome !== "string") return outcome.path;
  // The user removed it: nothing to explain.
  if (!signal.aborted) toast.error(CHAT_IMAGE_FAILURE_COPY[outcome]);
  return undefined;
}

interface PendingDraftConflict {
  readonly pendingText: string;
  readonly draft: string;
  readonly resolve: (sent: boolean) => void;
}

/** Sends a composer message; `has_draft` prompts the user to replace or open the terminal (SIGO-1037). */
async function sendMessage(
  send: PaneChatAgent["send"],
  text: string,
  onDraftConflict: (draft: string, pendingText: string) => Promise<boolean>,
): Promise<boolean> {
  const outcome = await send(text);
  if (outcome === "sent") return true;
  if (typeof outcome !== "string") return onDraftConflict(outcome.draft, text);
  toast.error(CHAT_SEND_FAILURE_COPY[outcome]);
  return false;
}

/**
 * Stops the agent's turn; when core saw no stop, says why and offers the terminal, where it can be stopped. Resolves
 * with the message the agent put back into its input, when it does so and Stop came before its answer: the last entry
 * is then the user's own (decision 0119 §8).
 */
async function stopTurn(
  agent: Pick<PaneChatAgent, "stop" | "handsBack">,
  state: ConversationState,
  onTerminal: () => void,
): Promise<ChatHandBack | undefined> {
  const outcome = await agent.stop();
  if (outcome === "stopped") {
    const last = agent.handsBack && state.status === "open" ? state.entries.at(-1) : undefined;
    return last?.kind === "user" ? { id: last.id, text: last.text } : undefined;
  }
  toast.error(CHAT_STOP_FAILURE_COPY[outcome], {
    action: { label: "Open in terminal", onClick: onTerminal },
  });
  return undefined;
}

/** Switches an agent setting; when it did not change, says why. */
async function changeSetting(
  setConfig: PaneChatAgent["setConfig"],
  configId: string,
  value: string,
): Promise<boolean> {
  const outcome = await setConfig(configId, value);
  if (outcome !== "set") toast.error(CHAT_CONFIG_FAILURE_COPY[outcome]);
  return outcome === "set";
}

/** The thread's status and its message for a conversation state (decision 0091). */
function threadStatus(
  state: ConversationState,
  onRetry: () => void,
): Pick<ChatThreadProps, "status" | "statusDetail" | "onRetry"> {
  const { status, detail, retry } = chatViewStatus(state);
  return { status, ...(detail && { statusDetail: detail }), ...(retry && { onRetry }) };
}

/**
 * The pane's files as Chat reaches them: open one in the file peek, search for the `@` picker, or read an image a
 * message was sent with; `computer` tells apart the same path on two computers.
 */
export interface PaneChatFiles {
  readonly open: (open: ChatToolOpen) => void;
  readonly search: SearchChatFiles;
  readonly images?: { readonly computer: string; readonly read: ReadChatImage } | undefined;
}

/** An image a message was sent with, read once from the terminal's computer and kept while Chat runs. */
function SentImage({
  path,
  images,
}: {
  readonly path: string;
  readonly images: NonNullable<PaneChatFiles["images"]>;
}) {
  const { data } = useQuery({
    queryKey: ["chat-sent-image", images.computer, path],
    queryFn: ({ signal }) => images.read(path, signal),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  const ref = useRef<HTMLImageElement | null>(null);
  // The object URL lives as long as this thumbnail, like the file peek's image (FileBlobImageViewer).
  useEffect(() => {
    const img = ref.current;
    if (!data || !img) return;
    const url = URL.createObjectURL(data);
    img.src = url;
    return () => {
      img.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
  }, [data]);
  return <img ref={ref} alt="" className="block size-full object-cover" />;
}

/**
 * What Chat does through the agent: send a message, stop its turn, save an image, list `/` commands, switch a setting,
 * page back.
 */
export type PaneChatAgent = Pick<
  PaneChat,
  | "send"
  | "stop"
  | "handsBack"
  | "uploadImage"
  | "commands"
  | "suggestion"
  | "setConfig"
  | "loadOlder"
  | "tasksFolded"
  | "setTasksFolded"
>;

/** Top banner shown in Chat when the native TUI requires direct interaction in the terminal (ADR-0086, SIGO-1035). */
function NeedsTerminalBanner({
  reason,
  onOpenTerminal,
}: {
  readonly reason: ConversationNeedsTerminalReason;
  readonly onOpenTerminal: () => void;
}) {
  return (
    <div
      role="alert"
      data-slot="chat-needs-terminal"
      data-reason={reason}
      className="m-1.5 flex flex-none items-center gap-2.5 rounded-row bg-status-attention-dim py-2 pr-2 pl-3 font-sans text-body text-fg ring-1 ring-line-hair ring-inset"
    >
      <SquareTerminal aria-hidden="true" className="size-4 flex-none text-status-attention" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium text-fg">{CHAT_NEEDS_TERMINAL_TITLE}</span>
        <span className="text-body-sm text-fg-muted">{CHAT_NEEDS_TERMINAL_COPY[reason]}</span>
      </span>
      <Button type="button" variant="float" size="small" onClick={onOpenTerminal}>
        Open in terminal
      </Button>
    </div>
  );
}

/** Chat view body for a pane: the read-only conversation and any request waiting on the user, or why Chat cannot show one. */
export function PaneChatBody({
  state,
  offlineEntries,
  connecting = false,
  request,
  activity,
  files,
  agent,
  view,
  agentName,
  agentApp,
  where,
  usage,
  draftKey,
  onTerminal,
  onNeedsTerminalOpen,
  onRetry,
}: {
  readonly state: ConversationState;
  /** The last known messages, shown read-only until the live conversation opens (SIGO-761). */
  readonly offlineEntries?: readonly ConversationEntry[] | undefined;
  /** The live conversation is only connecting: the loading skeleton shows, not the last known messages. */
  readonly connecting?: boolean | undefined;
  readonly request: ChatRequestState;
  readonly activity?: ChatActivity | undefined;
  readonly files?: PaneChatFiles | undefined;
  readonly agent: PaneChatAgent;
  /** Normal or Detailed (decision 0150), kept per pane (`usePaneChatView`). */
  readonly view?: ReturnType<typeof usePaneChatView> | undefined;
  /** The agent named in the composer (`chatAgentName`). */
  readonly agentName?: string | undefined;
  /** The agent's identifier as core reports it (`status.app`), for its mark when no conversation has started. */
  readonly agentApp?: string | null | undefined;
  /** The terminal's folder and branch, said when no conversation has started. */
  readonly where?: ChatThreadProps["where"];
  /** The agent's limits for the ring under the composer (`useChatUsage`). */
  readonly usage?: ChatUsage | undefined;
  /** The conversation the composer's draft belongs to, so it survives switching tabs (`ChatComposerOptions.draftKey`). */
  readonly draftKey?: string | undefined;
  readonly onTerminal: () => void;
  /** Temporary detour to Terminal from the Needs-the-terminal banner that auto-returns on clearance. */
  readonly onNeedsTerminalOpen?: (() => void) | undefined;
  readonly onRetry: () => void;
}) {
  const desktopBridge = useDesktopBridge();
  const [draftConflict, setDraftConflict] = useState<PendingDraftConflict>();
  const [replacingDraft, setReplacingDraft] = useState(false);
  const conflictRef = useRef<PendingDraftConflict | undefined>(undefined);
  useEffect(
    () => () => {
      conflictRef.current?.resolve(false);
    },
    [],
  );

  function askDraftConflict(draft: string, pendingText: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      conflictRef.current?.resolve(false);
      const next: PendingDraftConflict = { pendingText, draft, resolve };
      conflictRef.current = next;
      setDraftConflict(next);
    });
  }

  async function replaceDraftAndSend() {
    const conflict = draftConflict;
    if (!conflict || replacingDraft) return;
    setReplacingDraft(true);
    try {
      const outcome = await agent.send(conflict.pendingText, { replaceDraft: true });
      conflictRef.current = undefined;
      setDraftConflict(undefined);
      if (outcome === "sent") {
        conflict.resolve(true);
        return;
      }
      const reason = typeof outcome === "string" ? outcome : outcome.reason;
      toast.error(CHAT_SEND_FAILURE_COPY[reason]);
      conflict.resolve(false);
    } finally {
      setReplacingDraft(false);
    }
  }

  function openTerminalForDraft() {
    const conflict = draftConflict;
    if (!conflict || replacingDraft) return;
    conflictRef.current = undefined;
    setDraftConflict(undefined);
    conflict.resolve(false);
    // Let ChatComposer restore and persist the pending message before switching away from Chat.
    setTimeout(onTerminal, 0);
  }

  function cancelDraftConflict() {
    const conflict = draftConflict;
    if (!conflict || replacingDraft) return;
    conflictRef.current = undefined;
    setDraftConflict(undefined);
    conflict.resolve(false);
  }

  const images = files?.images;
  const config = "config" in state ? state.config : undefined;
  const { settings, onSetting } = useAgentSettings(config, {
    working: activity != null,
    free: !activity && !request.request && config !== undefined,
    setConfig: (configId, value) => changeSetting(agent.setConfig, configId, value),
  });
  const suggestion = useAgentSuggestion(agent.suggestion, {
    free: !activity && !request.request && state.status === "open",
    turn: state.status === "open" ? state.entries.at(-1)?.id : undefined,
  });
  // While connecting, the skeleton shows (decision 0091). Only a conversation that cannot be followed falls back to the
  // last known messages, read-only and without the live row.
  const snapshot = state.status === "open" || connecting ? undefined : offlineEntries;
  const thread = (
    <ChatThread
      // A fresh list when the live conversation replaces the snapshot, so it opens at the latest like any open.
      key={snapshot ? "snapshot" : "live"}
      bare
      // While the agent works or waits on the user, the current turn has not finished (decision 0150).
      entries={
        snapshot
          ? toChatEntries(snapshot, { view: view?.view })
          : state.status === "open"
            ? toChatEntries(state.entries, {
                live: activity != null || request.request != null,
                view: view?.view,
              })
            : []
      }
      view={view?.view}
      onView={view?.setView}
      {...(snapshot ? {} : threadStatus(state, onRetry))}
      agent={agentApp}
      where={where}
      renderMarkdown={(text) => (
        <MarkdownContent
          path=""
          text={text}
          variant="chat"
          onOpenFileLink={files && ((path) => files.open({ file: path }))}
          onCopyCode={(code) => copyText(code, "Could not copy the code.", desktopBridge)}
        />
      )}
      renderToolLines={(lines, path) => <HighlightedToolLines lines={lines} path={path} />}
      onOpenFile={files?.open}
      renderImage={images && ((path) => <SentImage path={path} images={images} />)}
      onCopy={(text) => copyText(text, "Could not copy the message.", desktopBridge)}
      composer={{
        agentName,
        searchFiles: files?.search,
        attachImage: (image, signal) => attachImage(agent.uploadImage, image, signal),
        listCommands: agent.commands,
        suggestion,
        // Stop shows while core reports the agent working, the same signal as the running strip (SIGO-511).
        onStop: activity ? () => stopTurn(agent, state, onTerminal) : undefined,
        // The agent's settings as it keeps them (decision 0114).
        settings,
        onSetting,
        usage,
        draftKey,
      }}
      loadingOlder={state.status === "open" && state.older === "loading"}
      onLoadOlder={
        state.status === "open" && state.older === "available" ? agent.loadOlder : undefined
      }
      request={request.request}
      activity={
        snapshot
          ? undefined
          : activity && state.status === "open"
            ? { ...activity, step: chatStep(state.entries) }
            : activity
      }
      tasksFolded={agent.tasksFolded}
      onTasksFolded={agent.setTasksFolded}
      // A snapshot is read-only: no composer until the live conversation opens.
      onSend={snapshot ? undefined : (text) => sendMessage(agent.send, text, askDraftConflict)}
      onKey={request.onKey}
      onAnswer={request.onAnswer}
      onTerminal={onTerminal}
    />
  );
  const draftDialog = (
    <ChatDraftGuardDialog
      draft={draftConflict?.draft}
      replacing={replacingDraft}
      onReplace={() => void replaceDraftAndSend()}
      onOpenTerminal={openTerminalForDraft}
      onCancel={cancelDraftConflict}
    />
  );
  const needsTerminal =
    !snapshot && (state.status === "open" || state.status === "notStarted")
      ? state.needsTerminal
      : undefined;
  if (!snapshot && !needsTerminal) {
    return (
      <>
        {thread}
        {draftDialog}
      </>
    );
  }
  // The live conversation needs the terminal or cannot be followed: keep the thread `h-full min-h-0`
  // so it shrinks cleanly to make room for the top banner or bottom offline notice.
  return (
    <div className="flex h-full min-h-0 flex-col">
      {needsTerminal && (
        <NeedsTerminalBanner
          reason={needsTerminal.reason}
          onOpenTerminal={onNeedsTerminalOpen ?? onTerminal}
        />
      )}
      {thread}
      {snapshot && (
        <p
          role="status"
          data-slot="chat-offline-snapshot"
          className="mx-auto w-full max-w-180 shrink-0 px-5 pb-3 text-caption text-fg-subtle"
        >
          Showing last known messages. This snapshot is not live.
        </p>
      )}
      {draftDialog}
    </div>
  );
}
