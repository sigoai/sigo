import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    statSync: vi.fn(actual.statSync),
  };
});

import { loadEnvironmentId, resetEnvironmentStateCache } from "../server.ts";

let root: string;
let stateDir: string;
let dbPath: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-sqlite-cache-"));
  stateDir = join(root, "state");
  dbPath = join(stateDir, "environment.sqlite");
  vi.mocked(statSync).mockClear();
});

afterEach(() => {
  try {
    chmodSync(stateDir, 0o700);
  } catch {
    // State directory may not exist in all assertions.
  }
  try {
    chmodSync(dbPath, 0o600);
  } catch {
    // Database file may not exist in all assertions.
  }
  resetEnvironmentStateCache();
  rmSync(root, { recursive: true, force: true });
});

describe("environment.sqlite in-memory read cache", () => {
  test("serves cached environmentId with zero fs/statSync calls and reloads after resetEnvironmentStateCache", () => {
    const envId = loadEnvironmentId(stateDir);
    expect(envId.length).toBeGreaterThan(0);

    // Clear stat counters and lock out both the state directory and SQLite file (0000):
    // pure in-memory cache hits must perform zero statSync / fs syscalls.
    vi.mocked(statSync).mockClear();
    chmodSync(dbPath, 0o000);
    chmodSync(stateDir, 0o000);
    expect(loadEnvironmentId(stateDir)).toBe(envId);
    expect(statSync).toHaveBeenCalledTimes(0);

    // Explicit reset invalidates the cache so the next call touches disk again.
    resetEnvironmentStateCache(stateDir);
    expect(() => loadEnvironmentId(stateDir)).toThrow(/EACCES|permission|open|private/i);
    chmodSync(stateDir, 0o700);
    chmodSync(dbPath, 0o600);
    expect(loadEnvironmentId(stateDir)).toBe(envId);
  });
});
