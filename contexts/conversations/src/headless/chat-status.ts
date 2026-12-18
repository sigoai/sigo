import type { ConversationState } from "../client.ts";
import { chatAgent } from "../contract.ts";
import type {
  ConversationAnswerFailure,
  ConversationImageFailure,
  ConversationNeedsTerminalReason,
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
  machine_target: "Chat is not available for terminals on a remote machine yet",
  no_foreground_process: "No agent process is running in this terminal",
  no_conversation_for_pid: "This agent has not started a conversation yet",
  invalid_transcript_file: "Could not read this agent's session",
  transcript_not_found: "This conversation's transcript was not found",
  unsupported_agent_version: "This version of the agent is not supported by this version of Sigo",
  unreadable_transcript: "This conversation's transcript could not be read",
  codex_daemon_mode:
    "Codex is running in daemon mode, so Chat cannot match this terminal to its conversation. Start Codex from Sigo or run codex --no-daemon",
};

/** Banner heading shown when the agent terminal needs direct interaction before Chat can send input (ADR-0086). */
export const CHAT_NEEDS_TERMINAL_TITLE = "Needs the terminal";

/** Concise explanation for each blocking TUI state shown in the Needs-the-terminal banner across Web, Desktop, and Mobile. */
export const CHAT_NEEDS_TERMINAL_COPY: Record<ConversationNeedsTerminalReason, string> = {
  unrecognized_prompt:
    "The agent is showing a prompt Chat does not recognize. Handle it in the terminal to continue.",
  update_prompt:
    "The agent is showing an update prompt. Handle it in the terminal before sending messages.",
  trust_dialog:
    "The agent is asking whether to trust this folder. Confirm it in the terminal to continue.",
  picker:
    "A terminal picker is open. Finish or close it in the terminal before continuing in Chat.",
  sign_in: "The agent is waiting for you to sign in. Complete sign-in in the terminal to continue.",
};

export const CHAT_SEND_FAILURE_COPY: Record<ConversationSendFailure, string> = {
  blocked: "The agent is waiting on a request. Answer it first.",
  forbidden: "This device can view this terminal but not type into it.",
  unavailable: "This terminal can no longer take input.",
  not_open: "Chat is not connected yet. Try again in a moment.",
  unknown: "Could not confirm the message reached the terminal. Check it before sending again.",
  has_draft: "The terminal has unsent text. Replace it or open the terminal to keep it.",
};

/** Draft-protection confirmation dialog copy shared across Web, Desktop, and Mobile (ADR-0086, SIGO-1037). */
export const CHAT_DRAFT_GUARD_TITLE = "Terminal has unsent text";
export const CHAT_DRAFT_GUARD_DESCRIPTION =
  "Sending from Chat will replace what is currently typed in the terminal input.";
export const CHAT_DRAFT_GUARD_REPLACE = "Replace and send";
export const CHAT_DRAFT_GUARD_OPEN_TERMINAL = "Open terminal";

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

/** Product names of the agents Chat knows, by the app their status reports (decision 0116). */
/** How Chat names a terminal's agent (`Message Claude Code`), from the app its status reports. */
export function chatAgentName(app: string | null | undefined): string {
  const name = app?.trim();
  if (!name) return "agent";
  return chatAgent(name)?.name ?? name;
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
