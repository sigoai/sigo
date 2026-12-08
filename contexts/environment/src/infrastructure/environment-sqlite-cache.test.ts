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

import {
  loadCoreSelection,
  loadEnvironmentId,
  resetEnvironmentStateCache,
  saveCoreSelection,
} from "../server.ts";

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
  test("serves cached environmentId and core selection with zero fs/statSync calls, write-through updates on saveCoreSelection, and reloads after resetEnvironmentStateCache", () => {
    const firstSocket = join(root, "first.sock");
    const secondSocket = join(root, "second.sock");

    const envId = loadEnvironmentId(stateDir);
    expect(envId.length).toBeGreaterThan(0);
    expect(loadCoreSelection(stateDir)).toBeUndefined();

    // Clear stat counters and lock out both the state directory and SQLite file (0000):
    // pure in-memory cache hits must perform zero statSync / fs syscalls.
    vi.mocked(statSync).mockClear();
    chmodSync(dbPath, 0o000);
    chmodSync(stateDir, 0o000);
    expect(loadEnvironmentId(stateDir)).toBe(envId);
    expect(loadCoreSelection(stateDir)).toBeUndefined();
    expect(statSync).toHaveBeenCalledTimes(0);

    // Restore permissions and save a core selection: write-through updates cache immediately
    // and subsequent reads perform zero statSync / fs syscalls.
    chmodSync(stateDir, 0o700);
    chmodSync(dbPath, 0o600);
    saveCoreSelection(stateDir, firstSocket);
    vi.mocked(statSync).mockClear();
    chmodSync(dbPath, 0o000);
    chmodSync(stateDir, 0o000);
    expect(loadEnvironmentId(stateDir)).toBe(envId);
    expect(loadCoreSelection(stateDir)).toBe(firstSocket);
    expect(statSync).toHaveBeenCalledTimes(0);

    // Updating selection overwrites the cached value immediately with zero statSync on subsequent hits.
    chmodSync(stateDir, 0o700);
    chmodSync(dbPath, 0o600);
    saveCoreSelection(stateDir, secondSocket);
    vi.mocked(statSync).mockClear();
    chmodSync(dbPath, 0o000);
    chmodSync(stateDir, 0o000);
    expect(loadEnvironmentId(stateDir)).toBe(envId);
    expect(loadCoreSelection(stateDir)).toBe(secondSocket);
    expect(statSync).toHaveBeenCalledTimes(0);

    // Explicit reset invalidates the cache so the next call touches disk again
    // (failing while mode is 0000, succeeding once 0700 / 0600).
    resetEnvironmentStateCache(stateDir);
    expect(() => loadCoreSelection(stateDir)).toThrow(/EACCES|permission|open/i);
    chmodSync(stateDir, 0o700);
    chmodSync(dbPath, 0o600);
    expect(loadEnvironmentId(stateDir)).toBe(envId);
    expect(loadCoreSelection(stateDir)).toBe(secondSocket);
  });
});
