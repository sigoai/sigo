import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Resolve entrypoint via `@sigo/host-daemon`'s declared `bin.sigo` so tests invoke the packaged `sigo` command.
const hostDaemonPackage = new URL("../../apps/host-daemon/package.json", import.meta.url);
const declared: unknown = JSON.parse(readFileSync(hostDaemonPackage, "utf8"));
const bin =
  typeof declared === "object" && declared !== null && "bin" in declared ? declared.bin : undefined;
const entry =
  typeof bin === "object" && bin !== null && "sigo" in bin && typeof bin.sigo === "string"
    ? bin.sigo
    : undefined;
if (!entry) throw new Error("@sigo/host-daemon must declare bin.sigo.");
const executable = process.env.SIGO_TEST_CLI ?? process.execPath;
const entryArgs = process.env.SIGO_TEST_CLI
  ? []
  : [fileURLToPath(new URL(entry, hostDaemonPackage))];

/** Run `sigo ...` synchronously and return exit code plus combined stdout and stderr. */
export function runSigo(env: NodeJS.ProcessEnv, ...args: string[]) {
  return runSigoWithInput(env, "", ...args);
}

/** Like `runSigo`, writing `input` to stdin (e.g. a token for `sigo login --token`). */
export function runSigoWithInput(env: NodeJS.ProcessEnv, input: string, ...args: string[]) {
  const result = spawnSync(executable, [...entryArgs, ...args], {
    env,
    input,
    encoding: "utf8",
    timeout: 15_000,
  });
  return { code: result.status, output: result.stdout + result.stderr };
}

/** Run `sigo start` and wait for it to print its local listening origin. */
export function runHostDaemon(env: NodeJS.ProcessEnv, startupTimeoutMs?: number) {
  const child = spawn(executable, [...entryArgs, "start"], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  let printed = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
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
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      const match = /Listening at (http:\/\/127\.0\.0\.1:\d+)\n/.exec(output);
      if (match?.[1]) resolve(match[1]);
    });
  }).finally(() => clearTimeout(startupTimer));
  return {
    origin,
    pid: child.pid,
    /** Daemon stdout accumulated so far (local notices like "new device connected"). */
    output: () => printed,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
      const stopped = once(child, "exit");
      child.kill();
      const forceStop = setTimeout(() => child.kill("SIGKILL"), 5_000);
      try {
        await stopped;
      } finally {
        clearTimeout(forceStop);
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
  const child = spawn(executable, [...entryArgs, command], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout,
  });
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

/** Run `sigo start` and wait for it to exit on its own (e.g. when Host daemon is already running). */
export function runHostDaemonToExit(env: NodeJS.ProcessEnv) {
  return runSigo(env, "start");
}

/** Run `sigo status`. */
export function runStatus(env: NodeJS.ProcessEnv) {
  return runSigo(env, "status");
}

/** Run `sigo devices ...`. */
export function runDevices(env: NodeJS.ProcessEnv, ...args: string[]) {
  return runSigo(env, "devices", ...args);
}
