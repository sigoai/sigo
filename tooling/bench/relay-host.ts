import { execFileSync, fork, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { loadSeconds, recordBytes, recordCount } from "./relay-probe-stream.ts";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const coreScript = join(repo, "tooling/accept/isolated-core.sh");
const localSite = join(repo, "tooling/tests/mobile-account-site.ts");
const probeScript = join(repo, "tooling/bench/relay-probe.py");

function run(env: NodeJS.ProcessEnv, command: string, ...args: string[]) {
  return execFileSync(command, args, {
    cwd: repo,
    env,
    timeout: 30_000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

export function revision() {
  return {
    revision: run(process.env, "git", "rev-parse", "HEAD"),
    workingTreeDirty: Boolean(run(process.env, "git", "status", "--porcelain")),
  };
}

export function startCore() {
  const shellEnv = { PATH: process.env.PATH };
  const root = run(shellEnv, "bash", coreScript, "up");
  const stop = () => run(shellEnv, "bash", coreScript, "down", root);
  try {
    const variables = z
      .record(z.string(), z.string())
      .parse(
        JSON.parse(
          run(
            shellEnv,
            "bash",
            "-c",
            ". \"$1/env.sh\" && node -p 'JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(HOME|HC_SESSION|HC_SOCKET|XDG_.*_DIR|XDG_.*_HOME|SIGO_STATE_DIR|PATH)$/.test(key))))'",
            "env",
            root,
          ),
        ),
      );
    const socket = z
      .string()
      .startsWith(root + "/")
      .parse(variables.HC_SOCKET);
    return {
      env: { ...variables, SIGO_PORT: "0" },
      socket,
      stateDirectory: join(root, "sigo-state"),
      version: run(variables, "hc", "--version"),
      async probe(signal: AbortSignal) {
        const name = "sigo-bench-" + randomBytes(6).toString("hex");
        const ready = join(root, name);
        run(
          variables,
          "hc",
          "run",
          "--bg",
          "--no-parent",
          "--no-notify",
          "--name",
          name,
          "python3",
          probeScript,
          ready,
          String(recordCount),
          String(recordBytes),
          String(loadSeconds),
        );
        const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
        while (
          !(await access(ready).then(
            () => true,
            () => false,
          ))
        ) {
          await setTimeout(30, undefined, { signal: deadline });
        }
        return name;
      },
      stop,
    };
  } catch (error) {
    stop();
    throw error;
  }
}

const readySchema = z.object({
  service: z.url(),
  webOrigin: z.url(),
  origin: z.url(),
  bearer: z.string().min(1),
});

export function startLocalRelay(env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const child = fork(localSite, [], {
    cwd: repo,
    env: { ...env, MOBILE_SITE_BENCHMARK: "1", MOBILE_SERVICE_PORT: "0", WEB_PORT: "0" },
    stdio: ["ignore", "ignore", "inherit", "ipc"],
    detached: true,
  });
  // Local account login happens before the IPC message; give the whole startup a timeout.
  return {
    async ready() {
      const waiting = new AbortController();
      const deadline = AbortSignal.any([signal, waiting.signal, AbortSignal.timeout(40_000)]);
      try {
        const [message] = await Promise.race([
          once(child, "message", { signal: deadline }),
          once(child, "exit", { signal: deadline }).then(([code]) => {
            throw new Error(`本地 Worker 提前退出（${code}）。`);
          }),
        ]);
        const parsed = readySchema.safeParse(message);
        if (!parsed.success) throw new Error("本地 Worker 返回无效的就绪信息。");
        return parsed.data;
      } finally {
        waiting.abort();
      }
    },
    stop: () => stopGroup(child),
  };
}

async function stopGroup(child: ChildProcess) {
  if (child.pid === undefined) return;
  const done = child.exitCode !== null || child.signalCode !== null;
  // The process group only contains the Worker started here and its Host daemon/login child processes.
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  }
  if (!done) await once(child, "exit", { signal: AbortSignal.timeout(10_000) });
}
