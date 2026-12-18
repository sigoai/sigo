import {
  AnswerFailureReason,
  ChannelEndReason,
  ChannelErrorCode,
  ConfigFailureReason,
  ImageFailureReason,
  NeedsTerminalReason,
  SendFailureReason,
  StopFailureReason,
  UnavailableReason,
} from "@sigo/daemon-protocol";

import type {
  ConversationNeedsTerminalReason,
  ConversationUnavailableReason,
} from "../contract/availability.ts";
import type {
  ConversationAnswerFailure,
  ConversationConfigFailure,
  ConversationImageFailure,
  ConversationSendFailure,
  ConversationStopFailure,
  ConversationsEndReason,
  ConversationsErrorCode,
} from "../contract/protocol.ts";

export const UNAVAILABLE_REASONS: Readonly<Record<number, ConversationUnavailableReason>> = {
  [UnavailableReason.NOT_AGENT_TERMINAL]: "not_agent_terminal",
  [UnavailableReason.UNSUPPORTED_AGENT]: "unsupported_agent",
  [UnavailableReason.NO_FOREGROUND_PROCESS]: "no_foreground_process",
  [UnavailableReason.NO_CONVERSATION_FOR_PID]: "no_conversation_for_pid",
  [UnavailableReason.INVALID_TRANSCRIPT_FILE]: "invalid_transcript_file",
  [UnavailableReason.TRANSCRIPT_NOT_FOUND]: "transcript_not_found",
  [UnavailableReason.MACHINE_TARGET]: "machine_target",
  [UnavailableReason.UNSUPPORTED_AGENT_VERSION]: "unsupported_agent_version",
  [UnavailableReason.UNREADABLE_TRANSCRIPT]: "unreadable_transcript",
  [UnavailableReason.CODEX_DAEMON_MODE]: "codex_daemon_mode",
};

export const NEEDS_TERMINAL_REASONS: Readonly<Record<number, ConversationNeedsTerminalReason>> = {
  [NeedsTerminalReason.UNRECOGNIZED_PROMPT]: "unrecognized_prompt",
  [NeedsTerminalReason.UPDATE_PROMPT]: "update_prompt",
  [NeedsTerminalReason.TRUST_DIALOG]: "trust_dialog",
  [NeedsTerminalReason.PICKER]: "picker",
  [NeedsTerminalReason.SIGN_IN]: "sign_in",
};

export const ERROR_CODES: Readonly<Record<number, ConversationsErrorCode>> = {
  [ChannelErrorCode.INVALID_REQUEST]: "invalid_request",
  [ChannelErrorCode.TERMINAL_NOT_FOUND]: "terminal_not_found",
  [ChannelErrorCode.LIMIT_EXCEEDED]: "limit_exceeded",
  [ChannelErrorCode.INTERNAL_ERROR]: "internal_error",
};

export const END_REASONS: Readonly<Record<number, ConversationsEndReason>> = {
  [ChannelEndReason.PROTOCOL_ERROR]: "protocol_error",
  [ChannelEndReason.ACCESS_REVOKED]: "access_revoked",
  [ChannelEndReason.CONVERSATION_ENDED]: "conversation_ended",
  [ChannelEndReason.CORE_CHANGED]: "core_changed",
  [ChannelEndReason.SHUTDOWN]: "shutdown",
};

export const SEND_FAILURES: Readonly<Record<number, ConversationSendFailure>> = {
  [SendFailureReason.BLOCKED]: "blocked",
  [SendFailureReason.FORBIDDEN]: "forbidden",
  [SendFailureReason.UNAVAILABLE]: "unavailable",
  [SendFailureReason.NOT_OPEN]: "not_open",
  [SendFailureReason.UNKNOWN]: "unknown",
  [SendFailureReason.HAS_DRAFT]: "has_draft",
};

export const STOP_FAILURES: Readonly<Record<number, ConversationStopFailure>> = {
  [StopFailureReason.NOT_STOPPED]: "not_stopped",
  [StopFailureReason.FORBIDDEN]: "forbidden",
  [StopFailureReason.UNAVAILABLE]: "unavailable",
  [StopFailureReason.NOT_OPEN]: "not_open",
  [StopFailureReason.UNKNOWN]: "unknown",
};

export const IMAGE_FAILURES: Readonly<Record<number, ConversationImageFailure>> = {
  [ImageFailureReason.FORBIDDEN]: "forbidden",
  [ImageFailureReason.INVALID]: "invalid",
  [ImageFailureReason.UNAVAILABLE]: "unavailable",
  [ImageFailureReason.NOT_OPEN]: "not_open",
  [ImageFailureReason.FAILED]: "failed",
};

export const CONFIG_FAILURES: Readonly<Record<number, ConversationConfigFailure>> = {
  [ConfigFailureReason.FORBIDDEN]: "forbidden",
  [ConfigFailureReason.UNAVAILABLE]: "unavailable",
  [ConfigFailureReason.NOT_OPEN]: "not_open",
  [ConfigFailureReason.FAILED]: "failed",
  [ConfigFailureReason.UNKNOWN]: "unknown",
};

export const ANSWER_FAILURES: Readonly<Record<number, ConversationAnswerFailure>> = {
  [AnswerFailureReason.STALE]: "stale",
  [AnswerFailureReason.FORBIDDEN]: "forbidden",
  [AnswerFailureReason.UNAVAILABLE]: "unavailable",
  [AnswerFailureReason.NOT_OPEN]: "not_open",
  [AnswerFailureReason.UNKNOWN]: "unknown",
};
