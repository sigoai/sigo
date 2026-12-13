import { CLAUDE_CODE_APP, CODEX_APP, type ConversationUnavailableReason } from "../contract.ts";
import type { ConversationTerminalFacts } from "./conversation-channel-session-types.ts";

export const NOT_STARTED_REASONS: ReadonlySet<ConversationUnavailableReason> = new Set([
  "no_session_for_pid",
  "transcript_not_found",
]);

/**
 * The agent process whose settings Chat offers before its first message: Codex by the token Sigo launched it with,
 * Claude Code by its pid. A new token means another process, whose settings are read again.
 */
export function startToken(facts: ConversationTerminalFacts | undefined): string | undefined {
  if (!facts || facts.remoteMachine) return undefined;
  if (facts.app === CODEX_APP) return facts.codexChat;
  return facts.app === CLAUDE_CODE_APP && facts.pid !== undefined
    ? `claude:${facts.pid}`
    : undefined;
}
