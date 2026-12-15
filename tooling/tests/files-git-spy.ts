import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Black-box PATH-based `git` spy wrapper for E2E Files specs (ADR-0072, SIGO-858).
// Records every real `git` argv executed by the out-of-process Host daemon (Rust or TS)
// and optionally stalls a specific `git status` attempt to exercise the real deadline path.

export interface GitSpyOptions {
  /** If set, `git status` attempt >= N sleeps for `stallSeconds` to trigger the daemon's real deadline. */
  readonly stallStatusFromAttempt?: number;
  readonly stallSeconds?: number;
}

export interface GitSpyHandle {
  readonly env: NodeJS.ProcessEnv;
  readInvocations(): string[][];
  statusRunCount(): number;
}

function resolveRealGit(): string {
  return execFileSync("which", ["git"], { encoding: "utf8" }).trim();
}

export function createGitSpy(root: string, options: GitSpyOptions = {}): GitSpyHandle {
  const realGit = resolveRealGit();
  const binDir = join(root, "git-spy-bin");
  const logFile = join(root, "git-spy.log");
  const statusCounterFile = join(root, "git-spy-status.count");
  mkdirSync(binDir, { recursive: true });

  const stallAttempt = options.stallStatusFromAttempt ?? 0;
  const stallSeconds = options.stallSeconds ?? 15;

  const script = `#!/bin/sh
LOG_FILE=${JSON.stringify(logFile)}
COUNTER_FILE=${JSON.stringify(statusCounterFile)}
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
  };
}
