import type { ConversationUnavailableReason } from "./availability.ts";

// The agents with a Chat view (ADR-0086), one entry per `status.app` an agent reports through core over OSC 7501,
// verbatim: Claude Code reports `claude-code` (its display label is `claude`), so look agents up by it, never by the
// label.

/**
 * Where an agent's Chat comes from: its own transcript, found by its process (`transcript`, Claude Code), or the
 * rollout the hook Sigo launches it with names (`rollout`, Codex).
 */
export type ChatSourceKind = "transcript" | "rollout";

/** The hook Sigo launches an agent with: Codex's names its conversation, Claude Code's reports its permission requests. */
export type ChatHook = "claude" | "codex";

/** An agent's runtime as host runtime discovery and Agent limits name it (ADR-0053). */
export type ChatAgentRuntime = "claude-code" | "codex" | "antigravity";

export interface ChatAgent {
  /** `status.app` the agent reports. */
  readonly app: string;
  readonly name: string;
  readonly runtime: ChatAgentRuntime;
  /** Its key in the terminal program table, which is all a phone knows of `status.app`. */
  readonly program: string;
  /** Absent when the agent's Chat adapter is not wired yet (ADR-0086). */
  readonly source?: ChatSourceKind;
  readonly hook?: ChatHook;
  /** It puts a message stopped before its answer back into its input (decision 0119 §8; Claude Code 2.1.345). */
  readonly handsBack: boolean;
  /** Chat reads the message it suggests next off its input on screen (decision 0127; Claude Code 2.1.346). */
  readonly suggests: boolean;
}

export const CHAT_AGENTS: readonly ChatAgent[] = [
  {
    app: "claude-code",
    name: "Claude Code",
    runtime: "claude-code",
    program: "claude",
    source: "transcript",
    hook: "claude",
    handsBack: true,
    suggests: true,
  },
  {
    app: "codex",
    name: "Codex",
    runtime: "codex",
    program: "codex",
    source: "rollout",
    hook: "codex",
    handsBack: false,
    suggests: false,
  },
  {
    // Native Antigravity TUI; wired to the transcript adapter in SIGO-1033.
    app: "antigravity",
    name: "Antigravity",
    runtime: "antigravity",
    program: "antigravity",
    handsBack: false,
    suggests: false,
  },
];

/** The agent reporting `app`, if Chat knows it. */
export function chatAgent(app: string | null | undefined): ChatAgent | undefined {
  return CHAT_AGENTS.find((agent) => agent.app === app);
}

/** The agent Sigo launches for `runtime` with a launch hook. */
export function chatLaunch(runtime: string): ChatAgent | undefined {
  return CHAT_AGENTS.find((agent) => agent.runtime === runtime && agent.hook !== undefined);
}

/**
 * Why a terminal has no Chat source, or undefined when it has one (ADR-0086): a transcript always; a rollout only
 * when Sigo launched the agent with its hook (`launched`, the terminal's label).
 */
export function missingChatSource(
  app: string | null | undefined,
  launched: boolean,
): ConversationUnavailableReason | undefined {
  const source = chatAgent(app)?.source;
  if (source === "transcript") return undefined;
  if (source === "rollout") return launched ? undefined : "not_launched_by_sigo";
  return app ? "unsupported_agent" : "not_agent_terminal";
}
