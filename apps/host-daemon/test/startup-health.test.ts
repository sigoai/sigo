import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import {
  readStartupHealth,
  recordStartupFailure,
  recordStartupServing,
  STARTUP_HEALTH_FILE,
  startupRetryDelayMs,
} from "../src/startup-health.ts";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "sigo-startup-health-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

test("counts consecutive failures until the daemon serves again", () => {
  expect(readStartupHealth(directory)).toBeUndefined();
  recordStartupFailure(directory, { version: "0.1.7", message: "first", now: 1_000 });
  expect(
    recordStartupFailure(directory, { version: "0.1.7", message: "second", now: 2_000 }),
  ).toEqual({
    schemaVersion: 1,
    outcome: "failed",
    version: "0.1.7",
    message: "second",
    consecutiveFailures: 2,
    firstFailureAt: 1_000,
    lastFailureAt: 2_000,
  });
  expect(statSync(join(directory, STARTUP_HEALTH_FILE)).mode & 0o777).toBe(0o600);

  recordStartupServing(directory, { version: "0.1.9", now: 3_000 });
  expect(readStartupHealth(directory)).toEqual({
    schemaVersion: 1,
    outcome: "serving",
    version: "0.1.9",
    since: 3_000,
  });
  expect(
    recordStartupFailure(directory, { version: "0.1.9", message: "again", now: 4_000 }),
  ).toMatchObject({ consecutiveFailures: 1, firstFailureAt: 4_000 });
});

test("ignores a record it cannot trust", () => {
  writeFileSync(join(directory, STARTUP_HEALTH_FILE), "{not json", { mode: 0o600 });
  expect(readStartupHealth(directory)).toBeUndefined();
  expect(
    recordStartupFailure(directory, { version: "0.1.9", message: "failed", now: 1 }),
  ).toMatchObject({ consecutiveFailures: 1 });
});

test("backs off exponentially on top of the service manager's ten second throttle", () => {
  // Total wait between attempts is the 10 s throttle plus this delay.
  expect([1, 2, 3, 4, 5, 6, 7, 50].map(startupRetryDelayMs)).toEqual([
    0, 10_000, 30_000, 70_000, 150_000, 290_000, 290_000, 290_000,
  ]);
});
