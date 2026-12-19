// Safe RAII wrapper around `tooling/accept/device-lock.sh --display` for shared macOS display runs.
import { execFileSync } from "node:child_process";
import { join } from "node:path";

export interface DisplayLockOptions {
  readonly repoRoot: string;
  readonly owner: string;
  readonly command: string;
  readonly waitSeconds?: number;
  readonly disabled?: boolean;
}

export interface DisplayLockLease {
  readonly token: string | null;
  release(): void;
}

export function acquireDisplayLock(options: DisplayLockOptions): DisplayLockLease {
  if (options.disabled) {
    return {
      token: null,
      release() {
        // No lock acquired when disabled or dry-run.
      },
    };
  }
  const script = join(options.repoRoot, "tooling/accept/device-lock.sh");
  const args = [
    script,
    "acquire",
    options.owner,
    "--display",
    "--pid",
    String(process.pid),
    "--command",
    options.command,
    ...(options.waitSeconds !== undefined ? ["--wait", String(options.waitSeconds)] : []),
    ...(process.env.HC_TERMINAL_ID ? ["--hc-terminal", process.env.HC_TERMINAL_ID] : []),
  ];
  const token = execFileSync("bash", args, {
    cwd: options.repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();

  if (!token) {
    throw new Error("device-lock.sh acquire --display returned an empty lock token.");
  }

  let released = false;
  return {
    token,
    release() {
      if (released) return;
      released = true;
      try {
        execFileSync("bash", [script, "release", token], {
          cwd: options.repoRoot,
          stdio: "ignore",
        });
      } catch {
        // Best-effort release on shutdown; status command surfaces any stuck lock.
      }
    },
  };
}

export async function withDisplayLock<T>(
  options: DisplayLockOptions,
  fn: () => Promise<T>,
): Promise<T> {
  const lease = acquireDisplayLock(options);
  try {
    return await fn();
  } finally {
    lease.release();
  }
}
