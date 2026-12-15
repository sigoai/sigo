import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Black-box PATH-based `git` spy wrapper for E2E Files specs (ADR-0072, SIGO-858, SIGO-859).
// Records every real `git` argv executed by the out-of-process Host daemon (Rust or TS),
// optionally stalls `git status` to exercise the real deadline path, and optionally holds
// the next `git ls-files --cached` subprocess so black-box tests can verify OS process kill on cancel.

export interface GitSpyOptions {
  /** If set, `git status` attempt >= N sleeps for `stallSeconds` to trigger the daemon's real deadline. */
  readonly stallStatusFromAttempt?: number;
  readonly stallSeconds?: number;
}

export interface GitSpyHandle {
  readonly env: NodeJS.ProcessEnv;
  readInvocations(): string[][];
  statusRunCount(): number;
  lsFilesRunCount(): number;
  /** Arm one-shot hold on the next `git ls-files --cached` call (records its OS PID and sleeps). */
  armHoldNextLsFiles(): void;
  /** Read the OS PID of the held `git ls-files` process once started, or undefined if not started yet. */
  readHeldLsFilesPid(): number | undefined;
}

function resolveRealGit(): string {
  return execFileSync("which", ["git"], { encoding: "utf8" }).trim();
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function createGitSpy(root: string, options: GitSpyOptions = {}): GitSpyHandle {
  const realGit = resolveRealGit();
  const binDir = join(root, "git-spy-bin");
  const logFile = join(root, "git-spy.log");
  const statusCounterFile = join(root, "git-spy-status.count");
  const holdLsFilesFlag = join(root, "git-spy-hold-ls-files.flag");
  const heldLsFilesPidFile = join(root, "git-spy-held-ls-files.pid");
  mkdirSync(binDir, { recursive: true });

  const stallAttempt = options.stallStatusFromAttempt ?? 0;
  const stallSeconds = options.stallSeconds ?? 15;

  const script = `#!/bin/sh
LOG_FILE=${JSON.stringify(logFile)}
COUNTER_FILE=${JSON.stringify(statusCounterFile)}
HOLD_LS_FLAG=${JSON.stringify(holdLsFilesFlag)}
HELD_LS_PID=${JSON.stringify(heldLsFilesPidFile)}
REAL_GIT=${JSON.stringify(realGit)}
STALL_FROM=${stallAttempt}
STALL_SECS=${stallSeconds}

{
  first=1
  for arg in "$@"; do
    if [ "$first" -eq 1 ]; then
      printf '%s' "$arg"
      first=0
    else
      printf '\\t%s' "$arg"
    fi
  done
  printf '\\n'
} >> "$LOG_FILE"

if [ -f "$HOLD_LS_FLAG" ]; then
  has_ls=0
  has_cached=0
  for arg in "$@"; do
    if [ "$arg" = "ls-files" ]; then has_ls=1; fi
    if [ "$arg" = "--cached" ]; then has_cached=1; fi
  done
  if [ "$has_ls" -eq 1 ] && [ "$has_cached" -eq 1 ]; then
    rm -f "$HOLD_LS_FLAG"
    printf '%s' "$$" > "$HELD_LS_PID"
    exec sleep 30
  fi
fi

if [ "$STALL_FROM" -gt 0 ]; then
  is_status=0
  for arg in "$@"; do
    if [ "$arg" = "status" ]; then
      is_status=1
      break
    fi
  done
  if [ "$is_status" -eq 1 ]; then
    count=0
    if [ -f "$COUNTER_FILE" ]; then
      count=$(cat "$COUNTER_FILE" 2>/dev/null || echo 0)
    fi
    count=$((count + 1))
    printf '%s' "$count" > "$COUNTER_FILE"
    if [ "$count" -ge "$STALL_FROM" ]; then
      exec sleep "$STALL_SECS"
    fi
  fi
fi

exec "$REAL_GIT" "$@"
`;

  const wrapperPath = join(binDir, "git");
  writeFileSync(wrapperPath, script, "utf8");
  chmodSync(wrapperPath, 0o755);

  const readInvocations = (): string[][] => {
    if (!existsSync(logFile)) return [];
    const content = readFileSync(logFile, "utf8");
    if (content.length === 0) return [];
    return content
      .trimEnd()
      .split("\n")
      .map((line) => line.split("\t"));
  };

  return {
    env: {
      PATH: `${binDir}:${process.env.PATH ?? ""}`,
    },
    readInvocations,
    statusRunCount(): number {
      return readInvocations().filter((args) => args.includes("status")).length;
    },
    lsFilesRunCount(): number {
      return readInvocations().filter(
        (args) => args.includes("ls-files") && args.includes("--cached"),
      ).length;
    },
    armHoldNextLsFiles(): void {
      rmSync(heldLsFilesPidFile, { force: true });
      writeFileSync(holdLsFilesFlag, "1", "utf8");
    },
    readHeldLsFilesPid(): number | undefined {
      if (!existsSync(heldLsFilesPidFile)) return undefined;
      const raw = readFileSync(heldLsFilesPidFile, "utf8").trim();
      const pid = Number.parseInt(raw, 10);
      return Number.isFinite(pid) && pid > 0 ? pid : undefined;
    },
  };
}
