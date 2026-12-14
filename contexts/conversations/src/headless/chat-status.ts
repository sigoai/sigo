import type { ConversationState } from "../client.ts";
import type {
  ConversationAnswerFailure,
  ConversationImageFailure,
  ConversationSendFailure,
  ConversationConfigFailure,
  ConversationStopFailure,
  ConversationUnavailableReason,
} from "../contract.ts";

// What the Chat view says when it cannot show a conversation or a message did not go out (decision 0091), shared by
// Web, Desktop and Mobile.

export const CHAT_UNAVAILABLE_COPY: Record<ConversationUnavailableReason, string> = {
  not_agent_terminal: "Regular terminals have no chat history",
  unsupported_agent: "Chat is not available for this agent yet",
  remote_machine: "Chat is not available for terminals on a remote machine yet",
  no_foreground_process: "No agent process is running in this terminal",
  no_session_for_pid: "This agent has not started a conversation yet",
  invalid_session_file: "Could not read this agent's session",
  transcript_not_found: "This conversation's transcript was not found",
  unsupported_agent_version: "This version of the agent is not supported by this version of Sigo",
  unreadable_transcript: "This conversation's transcript could not be read",
  not_launched_by_sigo: "Chat works for Codex and Antigravity started from the Create menu",
  agent_signed_out: "The agent is signed out. Its terminal shows how to sign in",
};

export const CHAT_SEND_FAILURE_COPY: Record<ConversationSendFailure, string> = {
  blocked: "The agent is waiting on a request. Answer it first.",
  forbidden: "This device can view this terminal but not type into it.",
  unavailable: "This terminal can no longer take input.",
  not_open: "Chat is not connected yet. Try again in a moment.",
  unknown: "Could not confirm the message reached the terminal. Check it before sending again.",
};

/** Why a picked option did not go in whole (decision 0131); the terminal shows where the question stands. */
export const CHAT_ANSWER_FAILURE_COPY: Record<ConversationAnswerFailure, string> = {
  stale: "The question is no longer open. Check the terminal.",
  forbidden: "This device can view this terminal but not type into it.",
  unavailable: "This terminal can no longer take input.",
  not_open: "Chat is not connected yet. Try again in a moment.",
  unknown: "Could not confirm the answer reached the terminal. Check the terminal first.",
};

/** Why Stop did not end the turn (SIGO-511); every one comes with Open in terminal, where the agent can be stopped. */
export const CHAT_STOP_FAILURE_COPY: Record<ConversationStopFailure, string> = {
  not_stopped: "Stop didn't take effect: the agent is still working.",
  forbidden: "This device can view this terminal but not stop it.",
  unavailable: "This agent can't be stopped from Chat yet.",
  not_open: "Chat is not connected yet. Try again in a moment.",
  unknown: "Could not confirm the agent stopped. Check the terminal.",
};

export const CHAT_CONFIG_FAILURE_COPY: Record<ConversationConfigFailure, string> = {
  forbidden: "This device can view this terminal but not change the agent's settings.",
  unavailable: "This agent's settings can't be changed from Chat.",
  not_open: "Chat is not connected yet. Try again in a moment.",
  failed: "The agent didn't take that setting.",
  unknown: "Could not confirm the setting changed. Check the terminal.",
};

export const CHAT_IMAGE_FAILURE_COPY: Record<ConversationImageFailure, string> = {
  forbidden: "This device can view this terminal but not type into it.",
  invalid: "Only PNG, JPEG, GIF or WebP images up to 8 MiB can be attached.",
  unavailable: "This terminal cannot take images right now.",
  not_open: "Chat is not connected yet. Try again in a moment.",
  failed: "The image did not upload. Try again.",
};

/** Why attaching an image is greyed out: a Chat bridge whose agent declares no image input (decision 0107). */
export const CHAT_IMAGES_REFUSED = "This agent doesn't take images in Chat.";

/** Product names of the agents Chat knows, by the app their status reports (decision 0116). */
const AGENT_NAMES: Readonly<Record<string, string>> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  agy: "Antigravity",
  antigravity: "Antigravity",
};

/** How Chat names a terminal's agent (`Message Claude Code`), from the app its status reports. */
export function chatAgentName(app: string | null | undefined): string {
  const name = app?.trim();
  if (!name) return "agent";
  return AGENT_NAMES[name] ?? name;
}

export type ChatViewStatus = "open" | "loading" | "notStarted" | "unavailable" | "error";

/** The thread's status for a conversation state, its message when it has its own, and whether trying again can help. */
export function chatViewStatus(state: ConversationState): {
  readonly status: ChatViewStatus;
  readonly detail?: string;
  readonly retry?: true;
} {
  switch (state.status) {
    case "loading":
    case "notStarted":
    case "open":
      return { status: state.status };
    case "unavailable":
      return {
        status: "unavailable",
        detail: `${CHAT_UNAVAILABLE_COPY[state.reason]}. The terminal view still works.`,
      };
    case "error":
      return { status: "error", retry: true };
    case "closed":
      // The channel ended for good (for example access was revoked): retrying here cannot help.
      return {
        status: "error",
        detail: "Chat lost its connection to this computer. The terminal is unaffected.",
      };
  }
}
