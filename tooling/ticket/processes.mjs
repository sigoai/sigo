// Checks for lingering background processes in the current worktree before an agent session stops.
// Lingering background shells, Metro, Host daemon, or Electron processes keep hc reporting "working",
// which prevents the orchestrator's `hc wait` from observing session completion.
import { execFileSync } from "node:child_process";
import { basename } from "node:path";

/** Agent CLIs themselves are not treated as leftover processes. */
const AGENT_CLI = new Set(["claude", "codex", "opencode", "pi"]);
/** Session-attached OS helpers (sleep prevention and notification chime) exit on their own. */
const SESSION_EXTRAS = new Set(["caffeinate", "afplay"]);
const SHELLS = new Set(["zsh", "bash", "fish", "sh", "dash", "ksh"]);

/**
 * Filters a process table down to leftover processes belonging to `dir`.
 * @param {{pid: number, ppid: number, pgid?: number, cwd: string, tty: string, executable: string}[]} rows
 * @param {{dir: string, self: number}} options `dir` is the worktree root; `self` and its ancestors are excluded
 *
 * Process groups along the invocation chain from `self` up to (but not including) the agent CLI
 * are also excluded (for example `head` in `cli.mjs close | head -1`), while the agent CLI's own
 * process group is still checked so backgrounded child processes are caught.
 */
export function leftoversOf(rows, { dir, self }) {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const ancestors = new Set();
  const groups = new Set();
  const parentsWithChildren = new Set(rows.map((row) => row.ppid));
  let belowAgent = true;
  let agent;
  for (let pid = self; pid > 1 && !ancestors.has(pid); pid = byPid.get(pid)?.ppid ?? 0) {
    ancestors.add(pid);
    const row = byPid.get(pid);
    if (row && AGENT_CLI.has(row.executable)) {
      agent ??= pid;
      belowAgent = false;
    }
    if (belowAgent && row?.pgid) groups.add(row.pgid);
  }
  const inside = (path) => path === dir || path.startsWith(`${dir}/`);
  function belongsToAgent(row) {
    const seen = new Set();
    for (let pid = row.ppid; pid > 1 && !seen.has(pid); pid = byPid.get(pid)?.ppid ?? 0) {
      if (pid === agent) return true;
      seen.add(pid);
    }
    return false;
  }
  return rows.filter(
    (row) =>
      !ancestors.has(row.pid) &&
      !AGENT_CLI.has(row.executable) &&
      !SESSION_EXTRAS.has(row.executable) &&
      !(row.pgid && groups.has(row.pgid)) &&
      inside(row.cwd) &&
      (!SHELLS.has(row.executable) ||
        /^\?+$/.test(row.tty) ||
        parentsWithChildren.has(row.pid) ||
        belongsToAgent(row)),
  );
}

function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch (error) {
    // lsof exits 1 when some processes are unreadable, while still writing readable entries to stdout.
    return typeof error.stdout === "string" ? error.stdout : "";
  }
}

/** Collects cwd and executable name only (never argv or env, which may contain secrets). */
export function processTable(read = run) {
  const cwds = new Map();
  let pid = 0;
  for (const line of read("lsof", ["-a", "-d", "cwd", "-F", "pn"]).split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) cwds.set(pid, line.slice(1));
  }
  return read("ps", ["-axo", "pid=,ppid=,pgid=,tty=,comm="])
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/))
    .filter(Boolean)
    .map(([, pid, ppid, pgid, tty, executable]) => ({
      pid: Number(pid),
      ppid: Number(ppid),
      pgid: Number(pgid),
      cwd: cwds.get(Number(pid)) ?? "",
      tty,
      executable: basename(executable).replace(/^-/, ""),
    }));
}
