import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { endWithWorker } from "./end-with-worker.ts";

const INSTANCE_LOCK_FILES = ["instance.lock", "companion.lock"] as const;
const MAX_DIRECT_SOCKET_BYTES = process.platform === "darwin" ? 96 : 100;

const holderRowSchema = z.object({
  host: z.string().min(1),
  pid: z.number().int().positive(),
  started_at: z.number().int().nonnegative(),
});

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

function isSqliteBusy(error: unknown): boolean {
  return (
    error instanceof Error &&
    "errcode" in error &&
    typeof error.errcode === "number" &&
    ((error.errcode & 0xff) === 5 || (error.errcode & 0xff) === 6)
  );
}

/** Read the live Host daemon holder from the Rust `instance.lock` (or legacy `companion.lock`) SQLite record. */
export async function readInstanceHolder(
  stateDirectory: string,
  { waitForHolder = true }: { waitForHolder?: boolean } = {},
): Promise<{ host: string; pid: number; startedAt: number } | undefined> {
  const lockPath = INSTANCE_LOCK_FILES.map((name) => join(stateDirectory, name)).find((path) =>
    existsSync(path),
  );
  if (!lockPath) return undefined;

  using database = new DatabaseSync(lockPath);
  database.exec("PRAGMA busy_timeout = 0");
  for (let attempt = 0; attempt < 40; attempt++) {
    let locked = false;
    try {
      database.exec("BEGIN IMMEDIATE");
      database.exec("ROLLBACK");
      return undefined;
    } catch (error: unknown) {
      if (!isSqliteBusy(error)) throw error;
      locked = true;
    }
    if (locked) {
      try {
        const row = database
          .prepare("SELECT host, pid, started_at FROM holder WHERE singleton = 1")
          .get();
        const parsed = holderRowSchema.safeParse(row);
        if (parsed.success && isPidAlive(parsed.data.pid)) {
          return {
            host: parsed.data.host,
            pid: parsed.data.pid,
            startedAt: parsed.data.started_at,
          };
        }
      } catch {
        // Table not initialized yet or WAL recovery in progress; retry briefly.
      }
      if (!waitForHolder) return undefined;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  return undefined;
}

function canonicalExistingPath(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    const parent = dirname(target);
    if (parent === target) return target;
    return join(canonicalExistingPath(parent), target.slice(parent.length + 1));
  }
}

/** Compute the Rust Host daemon Unix socket path (`<stateDir>/daemon.sock` or `/tmp/sigo-<uid>/<hash>.sock`). */
export function rustDaemonSocketPath(stateDirectory: string): string {
  const canonical = canonicalExistingPath(stateDirectory);
  const direct = join(canonical, "daemon.sock");
  if (Buffer.byteLength(direct, "utf8") <= MAX_DIRECT_SOCKET_BYTES) return direct;
  if (!process.getuid) throw new Error("Unix domain sockets require a POSIX UID.");
  const hash = createHash("sha256").update(canonical).digest("hex");
  return join(`/tmp/sigo-${process.getuid()}`, `${hash}.sock`);
}

/** Resolve lazily so Playwright discovery works before the executable is built. */
export function compiledSigo(): string {
  if (process.env.SIGO_TEST_CLI) {
    if (!existsSync(process.env.SIGO_TEST_CLI))
      throw new Error(`SIGO_TEST_CLI binary not found: ${process.env.SIGO_TEST_CLI}`);
    return process.env.SIGO_TEST_CLI;
  }
  const releaseBin = fileURLToPath(new URL("../../target/release/sigo", import.meta.url));
  if (existsSync(releaseBin)) return releaseBin;
  const debugBin = fileURLToPath(new URL("../../target/debug/sigo", import.meta.url));
  if (existsSync(debugBin)) return debugBin;
  throw new Error(
    "Run `cargo build --release --locked -p sigo` (or set SIGO_TEST_CLI) before running tests.",
  );
}

/** Run `sigo ...` synchronously and return exit code plus combined stdout and stderr. */
export function runSigo(env: NodeJS.ProcessEnv, ...args: string[]) {
  return runSigoWithInput(env, "", ...args);
}

/** Like `runSigo`, writing `input` to stdin (e.g. a token for `sigo computer link --token`). */
export function runSigoWithInput(env: NodeJS.ProcessEnv, input: string, ...args: string[]) {
  const { code, output } = runSigoCapture(env, args, input);
  return { code, output };
}

/** Holds a stand-in for `open` and `xdg-open`: first in PATH, it keeps a test out of the real browser and Desktop. */
const FAKE_OPENER = fileURLToPath(new URL("./fixtures/opener", import.meta.url));
const withFakeOpener = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...env,
  PATH: `${FAKE_OPENER}:${env.PATH ?? ""}`,
});

/** Capture independent streams for callers verifying versioned stdout. */
export function runSigoCapture(
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  input = "",
  executable = compiledSigo(),
) {
  const result = spawnSync(executable, args, {
    env: withFakeOpener(env),
    input,
    encoding: "utf8",
    timeout: 15_000,
  });
  return {
    code: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: result.stdout + result.stderr,
  };
}

/** Run `sigo daemon run` and wait for it to print its local listening origin. */
export function runHostDaemon(
  env: NodeJS.ProcessEnv,
  startupTimeoutMs?: number,
  json = false,
  executable = compiledSigo(),
  fixtureInput?: string,
) {
  const child = spawn(executable, ["daemon", "run", ...(json ? ["--json"] : [])], {
    env,
    stdio: [fixtureInput === undefined ? "ignore" : "pipe", "pipe", "inherit"],
  });
  endWithWorker(child);
  if (fixtureInput !== undefined) child.stdin?.end(fixtureInput);
  const { stdout } = child;
  if (!stdout) throw new Error("Host daemon stdout must be piped.");
  let printed = "";
  stdout.setEncoding("utf8").on("data", (chunk: string) => {
    printed += chunk;
  });
  let startupTimer: NodeJS.Timeout | undefined;
  const origin = new Promise<string>((resolve, reject) => {
    if (startupTimeoutMs !== undefined) {
      startupTimer = setTimeout(
        () => reject(new Error(`Host daemon did not start within ${startupTimeoutMs} ms.`)),
        startupTimeoutMs,
      );
    }
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`Host daemon exited: ${code}`)));
    let output = "";
    stdout.on("data", (chunk: string) => {
      output += chunk;
      const match = json
        ? /"type":"daemon_ready","socket":"([^"]+)".*\n/.exec(output)
        : /Listening on ([^\n]+)\n/.exec(output);
      if (match?.[1]) resolve(match[1]);
    });
  }).finally(() => clearTimeout(startupTimer));
  return {
    origin,
    pid: child.pid,
    /** Daemon stdout accumulated so far (local notices like "new device connected"). */
    output: () => printed,
    async stop() {
      if (child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
        const stopped = once(child, "exit");
        child.kill();
        const forceStop = setTimeout(() => child.kill("SIGKILL"), 5_000);
        try {
          await stopped;
        } finally {
          clearTimeout(forceStop);
        }
      }
      // If a full-restart upgrade replaced this daemon with a newer PID, stop the replacement too.
      const stateDir = env.SIGO_STATE_DIR;
      if (!stateDir) return;
      const replacement = await readInstanceHolder(stateDir, { waitForHolder: false }).catch(
        () => undefined,
      );
      if (!replacement || replacement.pid === child.pid || replacement.pid === process.pid) return;
      try {
        process.kill(replacement.pid, "SIGTERM");
      } catch {
        return;
      }
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        try {
          process.kill(replacement.pid, 0);
        } catch {
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      try {
        process.kill(replacement.pid, "SIGKILL");
      } catch {
        // Already exited.
      }
    },
  };
}

/**
 * Run a device-code command: resolve `verification` once the URL is printed and `exit` with the exit code and output.
 * Combines stdout and stderr so CLI prompts can be asserted regardless of stream.
 */
export function runLogin(
  env: NodeJS.ProcessEnv,
  command: "login" | "unlink" = "login",
  timeout?: number,
) {
  const child = spawn(
    compiledSigo(),
    command === "unlink" ? [command, "--yes"] : ["computer", "link", "--device-code"],
    {
      env: withFakeOpener(env),
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
    },
  );
  let output = "";
  const verification = new Promise<URL>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => reject(new Error(`${command} exited early:\n${output}`)));
    const read = (chunk: string) => {
      output += chunk;
      const match = /^(https?:\/\/\S+user_code=\S+)$/m.exec(output);
      if (match?.[1]) resolve(new URL(match[1]));
    };
    child.stdout.setEncoding("utf8").on("data", read);
    child.stderr.setEncoding("utf8").on("data", read);
  });
  const exit = once(child, "exit").then(([code]) => ({ code: code as number | null, output }));
  return {
    verification,
    exit,
    output: () => output,
    stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    },
  };
}

/** Run `sigo daemon run` and wait for it to exit on its own (e.g. when Host daemon is already running). */
export function runHostDaemonToExit(env: NodeJS.ProcessEnv) {
  return runSigo(env, "daemon", "run");
}

/** Run `sigo status`. */
export function runStatus(env: NodeJS.ProcessEnv) {
  return runSigo(env, "status");
}

function deviceArguments(args: string[]) {
  const [action, setting] = args;
  const requiresConfirmation =
    action === "approve" ||
    action === "revoke" ||
    action === "deny" ||
    (action === "approval" && setting === "off");
  return ["device", ...args, ...(requiresConfirmation ? ["--yes"] : [])];
}

/** Read devices or enable approvals without invoking privileged caller classification. */
export function runDevices(env: NodeJS.ProcessEnv, ...args: [] | ["approval", "on"]) {
  return runSigo(env, ...deviceArguments(args));
}

/**
 * Stores the owner's choice to trust new devices, for tests whose subject is not New-device approval.
 * Call it before the Host daemon starts: a running daemon asks the Core who the caller is.
 */
export function trustNewDevices(env: NodeJS.ProcessEnv): void {
  const { code, output } = runSigo(env, ...deviceArguments(["approval", "off"]));
  if (code !== 0) throw new Error(`Could not turn off New-device approval:\n${output}`);
}

/** Keep the test worker's protocol Core responsive while the daemon attributes the caller. */
export function runDevicesAsync(env: NodeJS.ProcessEnv, ...args: string[]) {
  return startSigoCapture(env, deviceArguments(args)).exit;
}

/** Launch a compiled command and expose output as it arrives before the exit receipt. */
export function startSigoCapture(
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  executable = compiledSigo(),
) {
  const child = spawn(executable, args, {
    env: withFakeOpener(env),
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 75_000,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const exit = new Promise<{ code: number | null; stdout: string; stderr: string; output: string }>(
    (resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve({ code, stdout, stderr, output: stdout + stderr }));
    },
  );
  return {
    exit,
    stdout: () => stdout,
    stop: () => child.kill("SIGINT"),
  };
}

/** Runs the compiled Host daemon with the environment of a test app, and waits until it serves. */
export async function startDesktopDaemon(env: Record<string, string>, binary = compiledSigo()) {
  const daemon = runHostDaemon({ SIGO_PORT: "0", ...env }, 30_000, false, binary);
  try {
    await daemon.origin;
  } catch (error) {
    await daemon.stop();
    throw error;
  }
  return daemon;
}
