import type { ConversationState } from "@sigo/conversations/client";
import type { ConversationUnavailableReason } from "@sigo/conversations/contract";

import { ChatThread, type ChatThreadProps } from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { copyFileText } from "../files/file-view-shared.tsx";
import { MarkdownContent } from "../files/markdown-preview.tsx";
import { toChatEntries } from "./chat-entries.ts";
import { HighlightedToolLines } from "./chat-tool-lines.tsx";
import type { ChatRequestState } from "./use-chat-request.ts";

const UNAVAILABLE_COPY: Record<ConversationUnavailableReason, string> = {
  not_agent_terminal: "Regular terminals have no chat history",
  unsupported_agent: "Chat is not available for this agent yet",
  remote_machine: "Chat is not available for terminals on a remote machine yet",
  no_foreground_process: "No agent process is running in this terminal",
  no_session_for_pid: "This agent has not started a conversation yet",
  invalid_session_file: "Could not read this agent's session",
  transcript_not_found: "This conversation's transcript was not found",
};

export function chatUnavailableCopy(reason: ConversationUnavailableReason): string {
  return UNAVAILABLE_COPY[reason];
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

/** Chat view body for a pane: the read-only conversation and any request waiting on the user, or why Chat cannot show one. */
export function PaneChatBody({
  state,
  request,
  onTerminal,
  onRetry,
}: {
  readonly state: ConversationState;
  readonly request: ChatRequestState;
  readonly onTerminal: () => void;
  readonly onRetry: () => void;
}) {
  const desktopBridge = useDesktopBridge();
  return (
    <ChatThread
      bare
      entries={state.status === "open" ? toChatEntries(state.entries) : []}
      {...threadStatus(state, onRetry)}
      renderMarkdown={(text) => (
        <MarkdownContent
          path=""
          text={text}
          variant="chat"
          onCopyCode={(code) => void copyFileText(code, "Copied code", desktopBridge)}
        />
      )}
      renderToolLines={(lines, path) => <HighlightedToolLines lines={lines} path={path} />}
      request={request.request}
      onKey={request.onKey}
      onTerminal={onTerminal}
    />
  );
}
