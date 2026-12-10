import type { ConversationState } from "@sigo/conversations/client";
import type {
  ConversationImageFailure,
  ConversationSendFailure,
  ConversationUnavailableReason,
} from "@sigo/conversations/contract";
import { toChatEntries } from "@sigo/conversations/headless";
import { terminalImageTypeSchema } from "@sigo/terminals/contract";

import {
  ChatThread,
  toast,
  type ChatActivity,
  type ChatThreadProps,
  type ChatToolOpen,
  type SearchChatFiles,
} from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { copyFileText } from "../files/file-view-shared.tsx";
import { MarkdownContent } from "../files/markdown-preview.tsx";
import { HighlightedToolLines } from "./chat-tool-lines.tsx";
import type { ChatRequestState } from "./use-chat-request.ts";
// Type only: use-pane-chat imports this module's copy at runtime.
import type { ChatImageUpload, PaneChat } from "./use-pane-chat.ts";

const UNAVAILABLE_COPY: Record<ConversationUnavailableReason, string> = {
  not_agent_terminal: "Regular terminals have no chat history",
  unsupported_agent: "Chat is not available for this agent yet",
  remote_machine: "Chat is not available for terminals on a remote machine yet",
  no_foreground_process: "No agent process is running in this terminal",
  no_session_for_pid: "This agent has not started a conversation yet",
  invalid_session_file: "Could not read this agent's session",
  transcript_not_found: "This conversation's transcript was not found",
  unsupported_agent_version: "This version of the agent is not supported by this version of Sigo",
  unreadable_transcript: "This conversation's transcript could not be read",
};

export function chatUnavailableCopy(reason: ConversationUnavailableReason): string {
  return UNAVAILABLE_COPY[reason];
}

const SEND_FAILURE_COPY: Record<ConversationSendFailure, string> = {
  blocked: "The agent is waiting on a request. Answer it first.",
  forbidden: "This device can view this terminal but not type into it.",
  unavailable: "This terminal can no longer take input.",
  not_open: "Chat is not connected yet. Try again in a moment.",
  unknown: "Could not confirm the message reached the terminal. Check it before sending again.",
};

const IMAGE_FAILURE_COPY: Record<ConversationImageFailure, string> = {
  forbidden: "This device can view this terminal but not type into it.",
  invalid: "Only PNG, JPEG, GIF or WebP images up to 8 MiB can be attached.",
  unavailable: "This terminal cannot take images right now.",
  not_open: "Chat is not connected yet. Try again in a moment.",
  failed: "The image did not upload. Try again.",
};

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
  if (!signal.aborted) toast.error(IMAGE_FAILURE_COPY[outcome]);
  return undefined;
}

/** Sends a composer message; anything but `sent` is explained, and the text goes back into the composer. */
async function sendMessage(
  send: (text: string) => Promise<"sent" | ConversationSendFailure>,
  text: string,
): Promise<boolean> {
  const outcome = await send(text);
  if (outcome === "sent") return true;
  toast.error(SEND_FAILURE_COPY[outcome]);
  return false;
}

/** The thread's status and its message for a conversation state (decision 0091). */
function threadStatus(
  state: ConversationState,
  onRetry: () => void,
): Pick<ChatThreadProps, "status" | "statusDetail" | "onRetry"> {
  switch (state.status) {
    case "loading":
    case "notStarted":
    case "open":
      return { status: state.status };
    case "unavailable":
      return {
        status: "unavailable",
        statusDetail: `${chatUnavailableCopy(state.reason)}. The terminal view still works.`,
      };
    case "error":
      return { status: "error", onRetry };
    case "closed":
      // The channel ended for good (for example access was revoked): retrying here cannot help.
      return {
        status: "error",
        statusDetail: "Chat lost its connection to this computer. The terminal is unaffected.",
      };
  }
}

/** The pane's files as Chat reaches them: open one in the file peek, or search for the `@` picker. */
export interface PaneChatFiles {
  readonly open: (open: ChatToolOpen) => void;
  readonly search: SearchChatFiles;
}

/** What Chat does through the agent: send a message, save an image, list the `/` commands, page earlier messages. */
export type PaneChatAgent = Pick<PaneChat, "send" | "uploadImage" | "commands" | "loadOlder">;

/** Chat view body for a pane: the read-only conversation and any request waiting on the user, or why Chat cannot show one. */
export function PaneChatBody({
  state,
  request,
  activity,
  files,
  agent,
  onTerminal,
  onRetry,
}: {
  readonly state: ConversationState;
  readonly request: ChatRequestState;
  readonly activity?: ChatActivity | undefined;
  readonly files?: PaneChatFiles | undefined;
  readonly agent: PaneChatAgent;
  readonly onTerminal: () => void;
  readonly onRetry: () => void;
}) {
  const desktopBridge = useDesktopBridge();
  return (
    <ChatThread
      bare
      // While the agent works or waits on the user, the current turn keeps its steps in view (decision 0102).
      entries={
        state.status === "open"
          ? toChatEntries(state.entries, activity != null || request.request != null)
          : []
      }
      {...threadStatus(state, onRetry)}
      renderMarkdown={(text) => (
        <MarkdownContent
          path=""
          text={text}
          variant="chat"
          onOpenFileLink={files && ((path) => files.open({ file: path }))}
          onCopyCode={(code) => void copyFileText(code, "Copied code", desktopBridge)}
        />
      )}
      renderToolLines={(lines, path) => <HighlightedToolLines lines={lines} path={path} />}
      onOpenFile={files?.open}
      onCopy={(text) => void copyFileText(text, "Copied message", desktopBridge)}
      composer={{
        searchFiles: files?.search,
        attachImage: (image, signal) => attachImage(agent.uploadImage, image, signal),
        listCommands: agent.commands,
      }}
      loadingOlder={state.status === "open" && state.older === "loading"}
      onLoadOlder={
        state.status === "open" && state.older === "available" ? agent.loadOlder : undefined
      }
      request={request.request}
      activity={activity}
      onSend={(text) => sendMessage(agent.send, text)}
      onKey={request.onKey}
      onTerminal={onTerminal}
    />
  );
}
