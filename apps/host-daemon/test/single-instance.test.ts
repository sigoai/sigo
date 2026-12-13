import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { HostDaemonLauncher } from "@sigo/environment/contract";
import { afterEach, beforeEach, expect, test } from "vitest";

import { startHostDaemon, type HostDaemonStart } from "../src/daemon.ts";

// Only one Host daemon instance may run per state directory at a time (ADR-0006). Observed solely via startHostDaemon:
// core socket points to a non-existent path with no account link or relay configured, so no outbound traffic occurs.

let root: string;
const started: HostDaemonStart[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-host-daemon-"));
});

afterEach(async () => {
  for (const result of started.splice(0))
    if (result.kind === "started") await result.hostDaemon.stop();
  rmSync(root, { recursive: true, force: true });
});

async function start(host: HostDaemonLauncher, stateDirectory = join(root, "state")) {
  const result = await startHostDaemon({
    host,
    stateDirectory,
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
  });
  started.push(result);
  return result;
}

test("同一个状态目录上第二次启动返回 already_running，并说明谁在运行", async () => {
  const before = Date.now();
  const first = await start("desktop");
  expect(first.kind).toBe("started");

  const second = await start("cli");
  expect(second).toEqual({
    kind: "already_running",
    holder: { host: "desktop", pid: process.pid, startedAt: expect.any(Number) },
  });
  if (second.kind !== "already_running") return;
  expect(second.holder.startedAt).toBeGreaterThanOrEqual(before);
  expect(second.holder.startedAt).toBeLessThanOrEqual(Date.now());
});

test("不同的状态目录互不影响", async () => {
  expect((await start("cli", join(root, "a"))).kind).toBe("started");
  expect((await start("cli", join(root, "b"))).kind).toBe("started");
});

test("第一个实例 stop() 之后可以再次启动", async () => {
  const first = await start("desktop");
  if (first.kind !== "started") throw new Error("first start failed");
  await first.hostDaemon.stop();

  const second = await start("cli");
  expect(second.kind).toBe("started");
  // New instance becomes the lock holder.
  const third = await start("desktop");
  expect(third).toMatchObject({ kind: "already_running", holder: { host: "cli" } });
});

test("持有者进程已经不在时接管残留锁", async () => {
  const stateDirectory = join(root, "state");
  // Another process starts Host daemon as CLI, then gets forcefully killed (no chance to call stop()).
  const holder = spawn(
    process.execPath,
    [
      "--conditions=@sigo/source",
      fileURLToPath(new URL("./hold-host-daemon.ts", import.meta.url)),
      stateDirectory,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise<void>((resolve, reject) => {
    let output = "";
    holder.once("exit", (code) => reject(new Error(`holder exited (${code}): ${output}`)));
    holder.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      output += chunk;
      if (output.includes("started\n")) resolve();
    });
  });

  const blocked = await start("desktop", stateDirectory);
  expect(blocked).toEqual({
    kind: "already_running",
    holder: { host: "cli", pid: holder.pid, startedAt: expect.any(Number) },
  });

  const exited = once(holder, "exit");
  holder.kill("SIGKILL");
  await exited;

  const resumed = await start("desktop", stateDirectory);
  expect(resumed.kind).toBe("started");
});
