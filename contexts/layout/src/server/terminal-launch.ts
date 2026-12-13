import type { AgentPreset, LayoutSpace, NewWorktree, TerminalLaunch } from "../contract.ts";

// Terminal launch vocabulary: shared core labels, the environment-side launcher port, and the argv
// builder that always runs a new Terminal inside the person's login shell.

/** Shared core labels written for new terminals: owning Space and Tab (matching Herdr App and rodeo `herdr.*` semantics). */
export const HERDR_SPACE_LABEL = "herdr.space";
export const HERDR_TAB_LABEL = "herdr.tab";
/** Sigo's own task name label; ignored by other clients' layout mounting. */
export const TERMINAL_NAME_LABEL = "sigo.name";

/** Reason a new worktree was rejected: invalid name, invalid branch, existing path/branch, or git command failure. */
export type WorktreeRejection = "name" | "branch" | "exists" | "failed";

/** Environment-side capability to launch terminals: resolve worktrees, start via core run, and reclaim terminals. */
export interface TerminalLauncher {
  /**
   * Resolve the cwd for a worktree identifier. `space` is undefined for a new Space (no repo yet):
   * when opening an existing checkout without a Space, the identifier is that checkout path and the environment must verify it still exists;
   * return undefined if the identifier does not belong to the Space's repo (or if given when the Space has no repo).
   */
  cwd(space: LayoutSpace | undefined, worktree: string | null): Promise<string | null | undefined>;
  /** Client-provided starting directory for a new Space (usually the focused terminal's cwd); return undefined to fall back to home. */
  folder?(folder: string): Promise<string | undefined>;
  /** Read the current directory of a source terminal on the same core for direct-split or direct-tab inheritance when available. */
  terminalCwd?(address: string): Promise<string | undefined>;
  /** Resolve a Space's directory or repository checkout as a fallback for direct new tabs when the source terminal cwd is unavailable. */
  spaceCwd?(space: LayoutSpace): Promise<string | undefined>;
  /** Target machine's user home directory, used as a directory fallback for direct splits and direct tabs. */
  homeDirectory?(): Promise<string | undefined>;
  /**
   * Create a new worktree in the repository owning `base` (already validated by `cwd`) and return its cwd.
   * Return a rejection reason if the name/branch is invalid, the directory/branch already exists, or git fails.
   */
  addWorktree(
    base: string,
    request: NewWorktree,
  ): Promise<{ cwd: string } | { rejected: WorktreeRejection }>;
  /**
   * How to launch an agent from the create menu in `cwd`: extra arguments, such as the hook that gives Codex a Chat
   * (ADR-0012) or Sigo's status line that gives Claude Code's Agent limits (ADR-0053), or a program to run instead of
   * the agent's own, such as the Chat bridge; plus labels. Undefined launches the agent plain.
   */
  agentLaunch?(preset: AgentPreset, cwd: string | null): Promise<AgentLaunch | undefined>;
  /**
   * Start the terminal and return its address and actual launch cwd (written to Space `folder`). When `cwd` is null,
   * the target core decides (used by `hc machine` targets to land in that machine's own home directory, SIGO-200).
   */
  run(request: {
    argv: string[];
    cwd: string | null;
    fallbackCwd?: string | null;
    targetLoginShell?: true;
    labels: Record<string, string>;
  }): Promise<{ address: string; cwd: string | null }>;
  kill(address: string): Promise<void>;
}

export interface AgentLaunch {
  /** Runs instead of the agent's own program (an argv, quoted like `args`). */
  readonly program?: readonly string[];
  readonly args: readonly string[];
  readonly labels: Record<string, string>;
}

/**
 * Build argv for a new terminal: always wrap in the user's login shell to match their PATH; omit `-c` when opening a plain shell.
 * An agent stays one command with the launch's args quoted onto it, so core's `foreground.pid` is the agent itself.
 */
export function terminalArgv(
  shell: string,
  run: TerminalLaunch,
  launch?: Pick<AgentLaunch, "program" | "args">,
): string[] {
  if (run.kind === "shell") return [shell, "-l"];
  if (run.kind === "agent-preset") {
    const program = launch?.program?.map(shellQuote) ?? [AGENT_PROGRAMS[run.preset]];
    const command = [...program, ...(launch?.args ?? []).map(shellQuote)].join(" ");
    return targetLoginArgv(`${command} <&3 >&4 2>&5 3<&- 4>&- 5>&-`);
  }
  return [shell, "-l", "-c", run.command];
}

/** POSIX single quotes, which zsh, bash and fish all read the same way for text without a backslash. */
const shellQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

const AGENT_PROGRAMS: Record<AgentPreset, string> = {
  claude: "claude",
  codex: "codex",
  opencode: "opencode",
  antigravity: "agy",
};

/**
 * Run `command` in the person's login shell (for their PATH) with login profiles on non-TTY standard streams. The
 * original stdin, stdout, and stderr stay open as file descriptors 3, 4, and 5 for probe output and an Agent's PTY.
 */
export function targetLoginArgv(command: string): string[] {
  return [
    "/bin/sh",
    "-c",
    'exec 3<&0 4>&1 5>&2; exec "${SHELL:-/bin/sh}" -l -c "$1" </dev/null >/dev/null 2>&1',
    "sigo-agent",
    command,
  ];
}
