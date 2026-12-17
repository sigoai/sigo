import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  DaemonRpcError,
  EnvironmentService,
  StatusCode,
  UPDATE_DAEMON_DOMAIN_CODE,
} from "@sigo/daemon-protocol";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { DaemonConnectionState } from "../src/daemon-connection-state.ts";
import { readDaemonStartupFailure } from "../src/daemon-health.ts";
import { DesktopUnixDaemonConnection } from "../src/unix-daemon-connection.ts";
import { MemoryDaemon } from "./memory-daemon.ts";

const healthFailure = {
  version: "1.2.3",
  code: "database_locked",
  message: "Could not open the database.",
  consecutiveFailures: 3,
  firstFailureAt: 100,
  lastFailureAt: 200,
};

let daemon: MemoryDaemon;
let directory: string;
let connection: DesktopUnixDaemonConnection;
let states: DaemonConnectionState[];

beforeEach(() => {
  vi.useFakeTimers();
  directory = mkdtempSync("/tmp/sigo-state-");
  chmodSync(directory, 0o700);
  daemon = new MemoryDaemon();
  states = [];
  connection = new DesktopUnixDaemonConnection({
    stateDirectory: directory,
    openCarrier: daemon.openCarrier,
  });
  connection.onStateChange((state) => states.push(state));
});

afterEach(() => {
  connection.close();
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

const statuses = () => states.map((state) => state.status);

function writeHealth(value: unknown, mode = 0o600) {
  const path = join(directory, "daemon-health.json");
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  chmodSync(path, mode);
  return path;
}

test("an idle connection accepts exactly one socket and schedules no timer", async () => {
  daemon.serve({ pid: 1 });
  connection.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(connection.state).toMatchObject({ status: "connected", generation: 1 });
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(daemon.attempts).toBe(1);
  expect(daemon.accepted).toBe(1);
});

test("socket EOF reconnects within 100 ms, stays in service, and publishes the next generation", async () => {
  daemon.serve({ pid: 1 });
  connection.start();
  await vi.advanceTimersByTimeAsync(0);
  daemon.serve({ pid: 2 });
  daemon.drop();
  await vi.advanceTimersByTimeAsync(0);
  expect(connection.state).toMatchObject({
    status: "reconnecting",
    graceDeadline: Date.now() + 10_000,
  });
  expect(connection.serving).toBe(true);
  await vi.advanceTimersByTimeAsync(99);
  expect(connection.state).toMatchObject({ status: "connected", generation: 2 });
  expect(statuses()).toEqual(["connected", "reconnecting", "connected"]);
  const hello = await connection.hello(AbortSignal.timeout(1_000));
  expect(hello.raw.daemon?.pid).toBe(2);
});

test("reconnect attempts follow the backoff and the grace period ends in unavailable", async () => {
  daemon.serve({ pid: 1 });
  connection.start();
  await vi.advanceTimersByTimeAsync(0);
  writeHealth({ outcome: "failed", schemaVersion: 1, ...healthFailure });
  daemon.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(daemon.attempts).toBe(1);
  for (const wait of [10, 25, 50, 100, 200, 500, 1_000, 1_000]) {
    const before = daemon.attempts;
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(daemon.attempts).toBe(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(daemon.attempts).toBe(before + 1);
  }
  await vi.advanceTimersByTimeAsync(10_000 - 2_885 - 1);
  expect(connection.serving).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(connection.serving).toBe(false);
  expect(connection.state).toEqual({
    status: "unavailable",
    reason: "not_running",
    startupHealth: healthFailure,
  });
  // The health file is read once per transition, not on every later attempt.
  writeHealth({ outcome: "failed", schemaVersion: 1, ...healthFailure, consecutiveFailures: 9 });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(connection.state).toMatchObject({ startupHealth: { consecutiveFailures: 3 } });
  expect(statuses()).toEqual(["connected", "reconnecting", "unavailable"]);

  daemon.serve({ pid: 2 });
  await vi.advanceTimersByTimeAsync(1_000);
  expect(connection.state).toMatchObject({ status: "connected", generation: 2 });
});

test("a daemon that drops every connection is not dialed in a tight loop", async () => {
  daemon.serve({ pid: 1 });
  connection.start();
  await vi.advanceTimersByTimeAsync(0);
  const ended = Date.now() + 10_000;
  while (Date.now() < ended) {
    daemon.drop();
    await vi.advanceTimersByTimeAsync(10);
  }
  expect(daemon.attempts).toBeLessThan(25);
});

test("pausing closes the socket and rejects calls until the connection starts again", async () => {
  daemon.serve({ pid: 1 });
  connection.start();
  await vi.advanceTimersByTimeAsync(0);
  connection.pause();
  expect(connection.state).toEqual({ status: "paused" });
  await expect(connection.status(AbortSignal.timeout(1_000))).rejects.toThrow("paused");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(daemon.attempts).toBe(1);
  connection.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(connection.state).toMatchObject({ status: "connected", generation: 2 });
});

test("a computer that stays offline keeps the diagnosis of its last failed start", async () => {
  writeHealth({ outcome: "failed", schemaVersion: 1, ...healthFailure });
  connection.pause();
  expect(connection.state).toEqual({ status: "paused", startupHealth: healthFailure });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(daemon.attempts).toBe(0);
});

test("an incompatible daemon is reported once and renegotiated after its socket closes", async () => {
  daemon.listen((rpc) =>
    rpc.handleUnary(EnvironmentService.method.hello, () => {
      throw new DaemonRpcError(
        StatusCode.FAILED_PRECONDITION,
        UPDATE_DAEMON_DOMAIN_CODE,
        "mismatch",
        { daemon_version: "0.9.0" },
      );
    }),
  );
  connection.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(connection.state).toEqual({
    status: "incompatible",
    updateTarget: "daemon",
    daemonVersion: "0.9.0",
  });
  await expect(connection.hello(AbortSignal.timeout(1_000))).rejects.toBeInstanceOf(
    EnvironmentUpdateRequired,
  );
  await vi.advanceTimersByTimeAsync(60_000);
  expect(daemon.attempts).toBe(1);
  daemon.serve({ pid: 2 });
  daemon.drop();
  await vi.advanceTimersByTimeAsync(99);
  expect(statuses()).toEqual(["incompatible", "connected"]);
});

test("a slow RPC fails on its own without dropping the shared connection", async () => {
  daemon.listen((rpc) => {
    rpc.handleUnary(EnvironmentService.method.hello, () => ({
      protocolVersion: 1,
      appVersion: "1.0.0",
      features: [],
      degraded: [],
    }));
    rpc.handleUnary(EnvironmentService.method.status, () => new Promise(() => {}));
  });
  connection.start();
  await vi.advanceTimersByTimeAsync(0);
  const failure = connection.status(new AbortController().signal).catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(11_000);
  expect(await failure).toMatchObject({ status: StatusCode.DEADLINE_EXCEEDED });
  expect(statuses()).toEqual(["connected"]);
  expect(daemon.accepted).toBe(1);
});

test("the startup health file yields only a valid, private failure record", () => {
  expect(readDaemonStartupFailure(directory)).toBeUndefined();
  const path = writeHealth({ outcome: "failed", schemaVersion: 1, ...healthFailure });
  expect(readDaemonStartupFailure(directory)).toEqual(healthFailure);
  writeHealth({ outcome: "serving", schemaVersion: 1, version: "1.2.3", since: 1 });
  expect(readDaemonStartupFailure(directory)).toBeUndefined();
  writeHealth({ outcome: "failed", schemaVersion: 2, ...healthFailure });
  expect(readDaemonStartupFailure(directory)).toBeUndefined();
  writeHealth("{");
  expect(readDaemonStartupFailure(directory)).toBeUndefined();
  writeHealth({ outcome: "failed", schemaVersion: 1, ...healthFailure }, 0o644);
  expect(readDaemonStartupFailure(directory)).toBeUndefined();
  rmSync(path);
  const target = join(directory, "elsewhere.json");
  writeFileSync(target, JSON.stringify({ outcome: "failed", schemaVersion: 1, ...healthFailure }), {
    mode: 0o600,
  });
  symlinkSync(target, path);
  expect(readDaemonStartupFailure(directory)).toBeUndefined();
});
