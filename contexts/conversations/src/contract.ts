// The agents with a Chat view. An app looks one up before it opens a Chat view; everything about the conversation
// itself comes from the Host daemon (ADR-0102).

/** An agent's runtime as host runtime discovery and Agent limits name it (ADR-0053). */
export type ChatAgentRuntime = "claude-code" | "codex" | "antigravity" | "opencode" | "pi";

export interface ChatAgent {
  /** `status.app` the agent reports, verbatim. */
  readonly app: string;
  readonly name: string;
  readonly runtime: ChatAgentRuntime;
  /** Its key in the terminal program table, which is all a phone knows of `status.app`. */
  readonly program: string;
}

export const CHAT_AGENTS: readonly ChatAgent[] = [
  { app: "claude-code", name: "Claude Code", runtime: "claude-code", program: "claude" },
  { app: "codex", name: "Codex", runtime: "codex", program: "codex" },
  { app: "antigravity", name: "Antigravity", runtime: "antigravity", program: "antigravity" },
  { app: "opencode", name: "OpenCode", runtime: "opencode", program: "opencode" },
  { app: "pi", name: "Pi", runtime: "pi", program: "pi" },
];

/** The agent reporting `app`, if Chat knows it. */
export function chatAgent(app: string | null | undefined): ChatAgent | undefined {
  return CHAT_AGENTS.find((agent) => agent.app === app);
}
