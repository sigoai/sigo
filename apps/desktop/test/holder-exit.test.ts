import { spawn } from "node:child_process";
import { once } from "node:events";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { watchHolderExit } from "../src/holder-exit.ts";

// Desktop acts only as a client while a CLI Host daemon is serving: watch the holder process and
// take over management as soon as it exits, without repeatedly spawning probe processes to race for the lock.

function holder() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1_000)"], {
    stdio: "ignore",
  });
  if (!child.pid) throw new Error("child did not start");
  return { child, pid: child.pid };
}

// Advance polling ticks with fake timers: "fires on next tick" and "stops firing afterward" are deterministic steps without real waits or wall-clock bounds.
// Child process spawn and exit remain real (libuv events, unaffected by fake timers).
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});

afterEach(() => {
  vi.useRealTimers();
});

test("持有者进程退出后下一拍就回调一次", async () => {
  const { child, pid } = holder();
  let exits = 0;
  watchHolderExit(pid, () => exits++, 50);
  vi.advanceTimersByTime(200);
  expect(exits).toBe(0);
  child.kill("SIGKILL");
  await once(child, "exit");
  vi.advanceTimersByTime(50);
  expect(exits).toBe(1);
  vi.advanceTimersByTime(500);
  expect(exits).toBe(1);
});

test("取消后持有者退出也不回调", async () => {
  const { child, pid } = holder();
  let exits = 0;
  const cancel = watchHolderExit(pid, () => exits++, 50);
  cancel();
  child.kill("SIGKILL");
  await once(child, "exit");
  vi.advanceTimersByTime(500);
  expect(exits).toBe(0);
});
