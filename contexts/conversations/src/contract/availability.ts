import { z } from "zod";

// Why a terminal has no Chat view. Stable codes; the UI maps each to user-facing copy.
export const conversationUnavailableReasonSchema: z.ZodEnum<{
  not_agent_terminal: "not_agent_terminal";
  unsupported_agent: "unsupported_agent";
  no_foreground_process: "no_foreground_process";
  no_conversation_for_pid: "no_conversation_for_pid";
  invalid_transcript_file: "invalid_transcript_file";
  transcript_not_found: "transcript_not_found";
  machine_target: "machine_target";
  unsupported_agent_version: "unsupported_agent_version";
  unreadable_transcript: "unreadable_transcript";
  codex_daemon_mode: "codex_daemon_mode";
}> = z.enum([
  "not_agent_terminal",
  "unsupported_agent",
  "no_foreground_process",
  "no_conversation_for_pid",
  "invalid_transcript_file",
  "transcript_not_found",
  // The terminal runs on a remote machine: its pid and files are on that machine, so mapping it locally could show
  // an unrelated conversation. Waits for core's conversation reference (ADR-0012).
  "machine_target",
  // Fail safe (ADR-0012): the agent's version is outside what its adapter declares, or its transcript keeps failing
  // to parse, so Chat could show a wrong or partial conversation.
  "unsupported_agent_version",
  "unreadable_transcript",
  // Codex is running in its default shared app-server daemon mode, where the background daemon holds all rollouts and
  // the terminal's foreground process holds none, so Chat cannot safely match it to a conversation (ADR-0086).
  "codex_daemon_mode",
]);
export type ConversationUnavailableReason = z.infer<typeof conversationUnavailableReasonSchema>;

// Why the agent terminal currently requires user action in the terminal view before Chat can type into it (ADR-0086).
export const conversationNeedsTerminalReasonSchema: z.ZodEnum<{
  unrecognized_prompt: "unrecognized_prompt";
  update_prompt: "update_prompt";
  trust_dialog: "trust_dialog";
  picker: "picker";
  sign_in: "sign_in";
}> = z.enum(["unrecognized_prompt", "update_prompt", "trust_dialog", "picker", "sign_in"]);
export type ConversationNeedsTerminalReason = z.infer<typeof conversationNeedsTerminalReasonSchema>;
