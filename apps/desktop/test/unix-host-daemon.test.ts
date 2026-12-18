import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { DesktopUnixDaemonConnection } from "../src/unix-daemon-connection.ts";
import { UnixHostDaemon } from "../src/unix-host-daemon.ts";
import { MemoryDaemon } from "./memory-daemon.ts";

class FakeChild extends EventEmitter {
  exitCode: number | null = null;
  signalCode: string | null = null;
  readonly pid: number;

  constructor(pid: number) {
    super();
    this.pid = pid;
  }

  end(code: number | null, signal: string | null = null) {
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
  }

  kill(signal: string) {
    this.end(signal === "SIGTERM" ? 0 : null, signal === "SIGTERM" ? null : signal);
    return true;
  }
}

let daemon: MemoryDaemon;
let connection: DesktopUnixDaemonConnection;
let host: UnixHostDaemon;
let children: FakeChild[];
let observed: string[];

beforeEach(() => {
  vi.useFakeTimers();
  daemon = new MemoryDaemon();
  children = [];
  observed = [];
  connection = new DesktopUnixDaemonConnection({
    stateDirectory: "/nonexistent/sigo-unix-host-test",
    openCarrier: daemon.openCarrier,
  });
  host = new UnixHostDaemon({
    connection,
    onChange: () => observed.push(host.state.state),
    spawnDaemon: {
      executable: "/nonexistent/sigo",
      stateDirectory: "/nonexistent/sigo-unix-host-test",
      spawnChild: () => {
        const child = new FakeChild(100 + children.length);
        children.push(child);
        return child as unknown as ChildProcess;
      },
    },
  });
});

afterEach(() => {
  host.detach();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Launch with no Host daemon, and let the spawned child start serving. */
async function launchChild() {
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  expect(children).toHaveLength(1);
  daemon.serve({ pid: 100, host: "desktop" });
  await vi.advanceTimersByTimeAsync(100);
  expect(host.state).toEqual({ state: "running" });
}

test("adopts an externally started CLI daemon without spawning a duplicate", async () => {
  daemon.serve({ pid: 8888 });
  host.launch();
  await host.whenServing(new AbortController().signal);
  expect(host.state).toEqual({
    state: "external",
    holder: { host: "cli", pid: 8888, startedAt: 1_700_000_008_888 },
  });
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(host.ownsChild).toBe(false);
  expect(children).toHaveLength(0);
  expect(daemon.attempts).toBe(1);
});

test("takes over hosting when an external daemon goes away, but not while it restarts", async () => {
  daemon.serve({ pid: 8888 });
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  observed.length = 0;
  daemon.stop();
  await vi.advanceTimersByTimeAsync(1_000);
  daemon.serve({ pid: 8889 });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(children).toHaveLength(0);
  expect(observed).toEqual(["external"]);
  daemon.stop();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(children).toHaveLength(1);
});

test("a planned restart of the child stays running, and stopping ends its replacement", async () => {
  await launchChild();
  expect(host.ownsChild).toBe(true);
  observed.length = 0;
  daemon.serve({ pid: 4242, host: "desktop" });
  daemon.drop();
  await vi.advanceTimersByTimeAsync(5);
  children[0]?.end(0);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(children).toHaveLength(1);
  expect(observed).toEqual([]);
  expect(host.ownsChild).toBe(true);
  const kill = vi.spyOn(process, "kill").mockImplementation(() => {
    daemon.stop();
    return true;
  });
  await host.stop();
  expect(kill).toHaveBeenCalledExactlyOnceWith(4242, "SIGTERM");
  expect(connection.state).toEqual({ status: "paused" });
});

test("a crashed child shows the restart at once and is spawned again with backoff", async () => {
  await launchChild();
  daemon.stop();
  children[0]?.end(null, "SIGKILL");
  expect(host.state).toEqual({ state: "restarting" });
  await vi.advanceTimersByTimeAsync(900);
  expect(children).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1_100);
  expect(children).toHaveLength(2);
  children[1]?.end(1);
  await vi.advanceTimersByTimeAsync(1_900);
  expect(children).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1_100);
  expect(children).toHaveLength(3);
});

test("going online again starts a new startup period and spawns without waiting for the backoff", async () => {
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    children.at(-1)?.end(1);
    await vi.advanceTimersByTimeAsync(11_000);
  }
  children.at(-1)?.end(1);
  expect(connection.state.status).toBe("unavailable");
  const spawned = children.length;
  host.retry();
  expect(connection.state.status).toBe("connecting");
  await vi.advanceTimersByTimeAsync(0);
  expect(children).toHaveLength(spawned + 1);
  daemon.serve({ pid: 100 + spawned, host: "desktop" });
  await vi.advanceTimersByTimeAsync(100);
  expect(host.state).toEqual({ state: "running" });
});

test("stopping ends the child and launching again hosts a new one", async () => {
  await launchChild();
  const stopping = host.stop();
  daemon.stop();
  await stopping;
  expect(host.state).toEqual({ state: "stopped" });
  expect(children[0]?.exitCode).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(children).toHaveLength(1);
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  expect(children).toHaveLength(2);
  daemon.serve({ pid: 101, host: "desktop" });
  await vi.advanceTimersByTimeAsync(100);
  expect(host.state).toEqual({ state: "running" });
});

test("detaching leaves the external daemon running and stops connecting", async () => {
  daemon.serve({ pid: 8888 });
  host.launch();
  await vi.advanceTimersByTimeAsync(0);
  host.detach();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(daemon.attempts).toBe(1);
  expect(host.state).toEqual({ state: "stopped" });
});
