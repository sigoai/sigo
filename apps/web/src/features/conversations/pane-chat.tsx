import type { ConversationState } from "@sigo/conversations/client";
import type { ConversationUnavailableReason } from "@sigo/conversations/contract";

import { Button, ChatThread, Empty, EmptyDescription } from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { copyFileText } from "../files/file-view-shared.tsx";
import { MarkdownContent } from "../files/markdown-preview.tsx";
import { toChatEntries } from "./chat-entries.ts";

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

function Notice({
  text,
  onTerminal,
}: {
  readonly text: string;
  readonly onTerminal?: (() => void) | undefined;
}) {
  return (
    <Empty role="status" className="min-h-0 gap-3">
      <EmptyDescription className="text-body">{text}</EmptyDescription>
      {onTerminal && (
        <Button variant="secondary" size="small" onClick={onTerminal}>
          Open in terminal
        </Button>
      )}
    </Empty>
  );
}

/** Chat view body for a pane: read-only conversation, or the reason Chat cannot show one. */
export function PaneChatBody({
  state,
  agent,
  onTerminal,
}: {
  readonly state: ConversationState;
  readonly agent: string;
  readonly onTerminal: () => void;
}) {
  const desktopBridge = useDesktopBridge();
  switch (state.status) {
    case "loading":
      return <Notice text={`Loading ${agent} conversation…`} />;
    case "open":
      return (
        <ChatThread
          bare
          entries={toChatEntries(state.entries)}
          renderMarkdown={(text) => (
            <MarkdownContent
              path=""
              text={text}
              variant="chat"
              onCopyCode={(code) => void copyFileText(code, "Copied code", desktopBridge)}
            />
          )}
          onKey={() => undefined}
          onTerminal={onTerminal}
        />
      );
    case "unavailable":
      return <Notice text={chatUnavailableCopy(state.reason)} onTerminal={onTerminal} />;
    case "error":
      return <Notice text="Chat could not load this conversation" onTerminal={onTerminal} />;
    case "closed":
      return <Notice text="Chat connection closed" onTerminal={onTerminal} />;
  }
}
