import {
  brainAdapterForCliKind,
  hostRuntimeStatusSchema,
  type CliSubscriptionKind,
  type DetectedCliAgent,
  type HostRuntimeStatus,
} from "../contract.ts";

/**
 * Runs a command in the target environment's login shell, the way new terminals start (ADR-0057).
 * The command writes its output to file descriptor 4; `run` resolves that output, or `undefined`
 * when the shell fails or times out. A remote machine target lets its core choose the login shell.
 */
export interface LoginShellPort {
  run(command: string): Promise<string | undefined>;
}

/** Every coding agent host runtime discovery looks for: the coding plans, plus agents only started in terminals. */
export const HOST_RUNTIME_IDS = ["claude-code", "codex", "antigravity", "opencode"] as const;
export type HostRuntimeId = (typeof HOST_RUNTIME_IDS)[number];

/** One coding agent on the environment, as the Create menu and the Chat bridge read it. */
export interface HostRuntime {
  readonly id: HostRuntimeId;
  readonly status: HostRuntimeStatus;
  readonly executablePath?: string;
}

interface CodingAgentSpec {
  readonly id: CliSubscriptionKind;
  readonly displayName: string;
  /** Command names in lookup order; the first one is the canonical name. */
  readonly binaries: readonly [string, ...string[]];
  /** The agent's own login status check, which exits 0 only when it is signed in. */
  readonly loginStatusArgs: string;
}

/** An agent the Create menu starts that is not a coding plan; found means ready, as it has no login status check. */
interface TerminalAgentSpec {
  readonly id: Exclude<HostRuntimeId, CliSubscriptionKind>;
  readonly binaries: readonly [string, ...string[]];
}

const CODING_AGENTS: readonly CodingAgentSpec[] = [
  {
    id: "claude-code",
    displayName: "Claude Code",
    binaries: ["claude"],
    loginStatusArgs: "auth status",
  },
  { id: "codex", displayName: "Codex", binaries: ["codex"], loginStatusArgs: "login status" },
  {
    id: "antigravity",
    displayName: "Antigravity",
    binaries: ["agy", "antigravity"],
    loginStatusArgs: "login --status",
  },
];

const TERMINAL_AGENTS: readonly TerminalAgentSpec[] = [{ id: "opencode", binaries: ["opencode"] }];

const PROBE_MARKER = "sigo-host-runtime:";

/**
 * POSIX probe run by `/bin/sh` inside the login shell, so it reads the same `PATH` a new terminal
 * gets whatever the login shell is (zsh, bash, fish). For each agent it prints one line on file
 * descriptor 4: `<marker><id> TAB <absolute path> TAB <status> TAB <version>`.
 */
const POSIX_PROBE = [
  "export AGY_CLI_DISABLE_AUTO_UPDATE=true",
  "probe() {",
  "  id=$1; status_args=$2; shift 2; p=",
  '  for b in "$@"; do',
  '    c=$(command -v "$b" 2>/dev/null) || continue',
  "    case $c in /*) p=$c; break;; esac",
  "  done",
  "  v=; s=not_found",
  '  if [ -n "$p" ]; then',
  '    v=$("$p" --version </dev/null 2>/dev/null | head -n 1 | tr -d "\\t\\r")',
  '    if [ -z "$status_args" ] || "$p" $status_args </dev/null >/dev/null 2>&1; then s=ready; else s=sign_in_required; fi',
  "  fi",
  `  printf "${PROBE_MARKER}%s\\t%s\\t%s\\t%s\\n" "$id" "$p" "$s" "$v" >&4`,
  "}",
  ...CODING_AGENTS.map(
    (agent) => `probe ${agent.id} "${agent.loginStatusArgs}" ${agent.binaries.join(" ")}`,
  ),
  ...TERMINAL_AGENTS.map((agent) => `probe ${agent.id} "" ${agent.binaries.join(" ")}`),
].join("\n");

/**
 * Login shell command for host runtime discovery. The probe is single-quoted for the login shell,
 * which zsh, bash, and fish all read literally as long as it has no single quote or `\\` pair.
 */
export const HOST_RUNTIME_DISCOVERY_COMMAND: string = `exec /bin/sh -c '${POSIX_PROBE}'`;

interface ProbeLine {
  readonly executablePath: string;
  readonly status: HostRuntimeStatus;
  readonly version: string | undefined;
}

function parseProbeLines(output: string): Map<string, ProbeLine> {
  const lines = new Map<string, ProbeLine>();
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith(PROBE_MARKER)) continue;
    const [id, path = "", rawStatus, version = ""] = line.slice(PROBE_MARKER.length).split("\t");
    const status = hostRuntimeStatusSchema.safeParse(rawStatus);
    if (!id || !status.success || status.data === "not_found" || !path.startsWith("/")) continue;
    lines.set(id, {
      executablePath: path.slice(0, 4096),
      status: status.data,
      version: version.trim().slice(0, 120) || undefined,
    });
  }
  return lines;
}

export interface DiscoverHostRuntimesOptions {
  readonly shell: LoginShellPort;
  readonly now?: (() => number) | undefined;
}

/** One host runtime discovery probe: the coding plans Bots use, and every agent the Create menu starts. */
export interface HostRuntimeProbe {
  readonly codingPlans: DetectedCliAgent[];
  readonly runtimes: readonly HostRuntime[];
}

/**
 * Host runtime discovery: resolve each coding agent's absolute path, version, and login status
 * through the environment's login shell, in one probe. Resolves `undefined` when the login shell
 * itself fails, so the caller keeps its stored result instead of reporting every agent as not found.
 */
export async function probeHostRuntimes(
  options: DiscoverHostRuntimesOptions,
): Promise<HostRuntimeProbe | undefined> {
  const output = await options.shell.run(HOST_RUNTIME_DISCOVERY_COMMAND);
  if (output === undefined) return undefined;
  const found = parseProbeLines(output);
  const updatedAt = (options.now ?? Date.now)();
  const codingPlans = CODING_AGENTS.map((agent): DetectedCliAgent => {
    const line = found.get(agent.id);
    const binary =
      agent.binaries.find((name) => line?.executablePath.endsWith(`/${name}`)) ?? agent.binaries[0];
    return {
      id: agent.id,
      binary,
      displayName: agent.displayName,
      detected: line !== undefined,
      status: line?.status ?? "not_found",
      ...(line !== undefined && { executablePath: line.executablePath }),
      ...(line?.version !== undefined && { version: line.version }),
      brainAdapterKind: brainAdapterForCliKind(agent.id),
      codingRunCommand: binary,
      updatedAt,
    };
  });
  const runtimes = HOST_RUNTIME_IDS.map((id): HostRuntime => {
    const line = found.get(id);
    return line
      ? { id, status: line.status, executablePath: line.executablePath }
      : { id, status: "not_found" };
  });
  return { codingPlans, runtimes };
}

/** The coding plans from one host runtime discovery probe (see `probeHostRuntimes`). */
export async function discoverHostRuntimes(
  options: DiscoverHostRuntimesOptions,
): Promise<DetectedCliAgent[] | undefined> {
  return (await probeHostRuntimes(options))?.codingPlans;
}

/** Discovery result before the first successful probe: every coding agent `not_found`. */
export function undiscoveredHostRuntimes(now: number): DetectedCliAgent[] {
  return CODING_AGENTS.map((agent) => ({
    id: agent.id,
    binary: agent.binaries[0],
    displayName: agent.displayName,
    detected: false,
    status: "not_found",
    brainAdapterKind: brainAdapterForCliKind(agent.id),
    codingRunCommand: agent.binaries[0],
    updatedAt: now,
  }));
}
