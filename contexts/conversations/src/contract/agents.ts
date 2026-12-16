import type { ConversationUnavailableReason } from "./availability.ts";

// The agents with a Chat view (ADR-0012), one entry per `status.app` an agent reports through core over OSC 7501,
// verbatim: Claude Code reports `claude-code` (its display label is `claude`), so look agents up by it, never by the
// label. Adding an agent is one entry here and an adapter under `server/agents/`.

/**
 * Where an agent's Chat comes from: its own transcript, found by its process (`transcript`, Claude Code); the rollout
 * the hook Sigo launches it with names (`rollout`, Codex); the Chat bridge, which drives it over ACP (`bridge`); or
 * nowhere, for an agent's own TUI whose Chat comes only from launching the bridge for it (`none`).
 */
export type ChatSourceKind = "transcript" | "rollout" | "bridge" | "none";

/** The hook Sigo launches an agent with: Codex's names its conversation, Claude Code's reports its permission requests. */
export type ChatHook = "claude" | "codex";

/** An agent's runtime as host runtime discovery and Agent limits name it (ADR-0053). */
export type ChatAgentRuntime = "claude-code" | "codex" | "antigravity";

export interface ChatAgent {
  /** `status.app` the agent reports; a bridge reports its agent's bridge app, which `sigo chat <app>` also takes. */
  readonly app: string;
  readonly name: string;
  readonly runtime: ChatAgentRuntime;
  /** Its key in the terminal program table, which is all a phone knows of `status.app`. */
  readonly program: string;
  readonly source: ChatSourceKind;
  readonly hook?: ChatHook;
  /** A bridge's agent: the command that starts it speaking ACP on stdio, and the versions the bridge drives. */
  readonly acp?: {
    readonly command: readonly string[];
    /**
     * Versions the bridge drives (ADR-0012 fail safe): `command` prints the agent's version; outside `from`
     * (inclusive) to `below`, Chat is unavailable and only the terminal view is offered.
     */
    readonly versions: {
      readonly command: readonly string[];
      readonly from: readonly number[];
      readonly below: readonly number[];
    };
  };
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
    // Probed with agy 1.5.27 (docs/prototypes/chat-view/FINDINGS.md).
    app: "agy",
    name: "Antigravity",
    runtime: "antigravity",
    program: "antigravity",
    source: "bridge",
    acp: {
      command: ["agy", "acp"],
      versions: { command: ["agy", "--version"], from: [1, 5, 0], below: [2, 0, 0] },
    },
    handsBack: false,
    suggests: false,
  },
  {
    app: "antigravity",
    name: "Antigravity",
    runtime: "antigravity",
    program: "antigravity",
    source: "none",
    handsBack: false,
    suggests: false,
  },
];

/** The agent reporting `app`, if Chat knows it. */
export function chatAgent(app: string | null | undefined): ChatAgent | undefined {
  return CHAT_AGENTS.find((agent) => agent.app === app);
}

/** The agent Sigo launches for `runtime` so that its terminal has Chat: with its hook, or as the Chat bridge. */
export function chatLaunch(runtime: string): ChatAgent | undefined {
  return CHAT_AGENTS.find(
    (agent) => agent.runtime === runtime && (agent.hook !== undefined || agent.source === "bridge"),
  );
}

/**
 * Why a terminal has no Chat source, or undefined when it has one (ADR-0012): a transcript always; a rollout or the
 * Chat bridge only when Sigo launched the agent with its hook or as the bridge (`launched`, the terminal's label);
 * an agent's own TUI never.
 */
export function missingChatSource(
  app: string | null | undefined,
  launched: boolean,
): ConversationUnavailableReason | undefined {
  const source = chatAgent(app)?.source;
  if (source === "transcript") return undefined;
  if (source === "rollout" || source === "bridge")
    return launched ? undefined : "not_launched_by_sigo";
  if (source === "none") return "not_launched_by_sigo";
  return app ? "unsupported_agent" : "not_agent_terminal";
}
