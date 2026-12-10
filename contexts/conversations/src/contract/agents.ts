// Agents with a Chat source (ADR-0012). The value is the `status.app` an agent reports through core over OSC 7501,
// verbatim: Claude Code reports `claude-code` (its display label is `claude`), so compare against this, never the label.

/** `status.app` of Claude Code. */
export const CLAUDE_CODE_APP: string = "claude-code";
/** `status.app` of Codex: a Chat source only when Sigo launched it with its SessionStart hook. */
export const CODEX_APP: string = "codex";
