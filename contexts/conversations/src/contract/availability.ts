import { z } from "zod";

// Why a terminal has no Chat view. Stable codes; the UI maps each to user-facing copy.
export const conversationUnavailableReasonSchema: z.ZodEnum<{
  not_agent_terminal: "not_agent_terminal";
  unsupported_agent: "unsupported_agent";
  no_foreground_process: "no_foreground_process";
  no_session_for_pid: "no_session_for_pid";
  invalid_session_file: "invalid_session_file";
  transcript_not_found: "transcript_not_found";
  remote_machine: "remote_machine";
}> = z.enum([
  "not_agent_terminal",
  "unsupported_agent",
  "no_foreground_process",
  "no_session_for_pid",
  "invalid_session_file",
  "transcript_not_found",
  // The terminal runs on a remote machine: its pid and files are on that machine, so mapping it locally could show
  // an unrelated conversation. Waits for core's conversation reference (ADR-0012).
  "remote_machine",
]);
export type ConversationUnavailableReason = z.infer<typeof conversationUnavailableReasonSchema>;
