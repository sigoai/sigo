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
  not_launched_by_sigo: "not_launched_by_sigo";
  agent_signed_out: "agent_signed_out";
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
  // Codex names its conversation only to the SessionStart hook Sigo adds when it launches Codex from the Create menu;
  // a Codex typed into a terminal has no hook, so Chat cannot tell which conversation it is in.
  "not_launched_by_sigo",
  // A Chat bridge's agent is not signed in, so it cannot start a conversation; the bridge's terminal says how to sign in.
  "agent_signed_out",
]);
export type ConversationUnavailableReason = z.infer<typeof conversationUnavailableReasonSchema>;
