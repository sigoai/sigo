// `worktree-manager.sh processes`: processes that an agent left behind in its worktree. They keep ports and locks, and
// `hc` reports the session as working for as long as they live, so whoever waits for it never sees the end.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

export type ProcessRow = {
  pid: number;
  ppid: number;
  pgid?: number;
  cwd: string;
  tty: string;
  executable: string;
};

/** Agent CLIs themselves are not treated as leftover processes. */
const AGENT_CLI = new Set(["claude", "codex", "opencode", "pi"]);
/** Session-attached OS helpers (sleep prevention and notification chime) exit on their own. */
const SESSION_EXTRAS = new Set(["caffeinate", "afplay"]);
const SHELLS = new Set(["zsh", "bash", "fish", "sh", "dash", "ksh"]);

/**
 * Filters a process table down to the processes that were left behind in `dir`, the worktree root. `self` and its
 * ancestors are excluded.
 *
 * Process groups along the invocation chain from `self` up to (but not including) the agent CLI are also excluded (for
 * example `head` in `worktree-manager.sh processes | head -1`), while the agent CLI's own process group is still
 * checked, so child processes in the background are caught.
 */
export function leftoversOf(
  rows: readonly ProcessRow[],
  { dir, self }: { dir: string; self: number },
): ProcessRow[] {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const ancestors = new Set<number>();
  const groups = new Set<number>();
  const parentsWithChildren = new Set(rows.map((row) => row.ppid));
  let belowAgent = true;
  let agent: number | undefined;
  for (let pid = self; pid > 1 && !ancestors.has(pid); pid = byPid.get(pid)?.ppid ?? 0) {
    ancestors.add(pid);
    const row = byPid.get(pid);
    if (row && AGENT_CLI.has(row.executable)) {
      agent ??= pid;
      belowAgent = false;
    }
    if (belowAgent && row?.pgid) groups.add(row.pgid);
  }
  const inside = (path: string) => path === dir || path.startsWith(`${dir}/`);
  function belongsToAgent(row: ProcessRow) {
    const seen = new Set<number>();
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

function run(cmd: string, args: string[]): string {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch (error) {
    // lsof exits 1 when some processes are unreadable, while still writing readable entries to stdout.
    if (
      error instanceof Error &&
      "stdout" in error &&
      typeof error.stdout === "string" &&
      error.stdout
    )
      return error.stdout;
    throw error;
  }
}

/** Collects cwd and executable name only (never argv or env, which may contain secrets). */
export function processTable(read = run): ProcessRow[] {
  const cwds = new Map<number, string>();
  let pid = 0;
  for (const line of read("lsof", ["-a", "-d", "cwd", "-F", "pn"]).split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid) cwds.set(pid, line.slice(1));
  }
  return read("ps", ["-axo", "pid=,ppid=,pgid=,tty=,comm="])
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
      if (!match) return [];
      const [, id = "", parent, group, tty = "", command = ""] = match;
      return [
        {
          pid: Number(id),
          ppid: Number(parent),
          pgid: Number(group),
          cwd: cwds.get(Number(id)) ?? "",
          tty,
          executable: basename(command).replace(/^-/, ""),
        },
      ];
    });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const dir = realpathSync(process.argv[2] ?? process.cwd());
  const left = leftoversOf(processTable(), { dir, self: process.pid });
  if (left.length === 0) console.log(`No process was left behind in ${dir}`);
  else {
    console.error(`${left.length} process(es) still run in ${dir}:`);
    for (const { pid, executable, cwd } of left) console.error(`  ${pid} ${executable} (${cwd})`);
    console.error("Stop the ones that you started, then run this again.");
    process.exitCode = 1;
  }
}
