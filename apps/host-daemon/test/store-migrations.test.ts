import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import type { MigrationProgressEvent } from "@sigo/sqlite-store";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { migrateStateDirectoryStores } from "../src/store-migrations.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-store-mig-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("migrateStateDirectoryStores", () => {
  test("migrates present SQLite stores and emits progress when namespace migrations exceed 2000 ms", () => {
    const stateDir = join(root, "state");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });

    // Seed minimal existing SQLite files representing an older installation.
    for (const file of [
      "environment.sqlite",
      "access.sqlite",
      "notifications.sqlite",
      "bots.sqlite",
      "workspace-replica.sqlite",
    ]) {
      using db = new DatabaseSync(join(stateDir, file));
      db.exec("PRAGMA user_version = 0;");
    }

    // Advance synthetic clock by 600 ms per call so namespace migrations cross the 2000 ms threshold.
    let clockMs = 1_000;
    const progressEvents: MigrationProgressEvent[] = [];

    const result = migrateStateDirectoryStores({
      stateDirectory: stateDir,
      now: () => {
        clockMs += 600;
        return clockMs;
      },
      progressThresholdMs: 2_000,
      onProgress: (event) => progressEvents.push(event),
    });

    expect(result.migratedStores).toEqual([
      "environment.sqlite",
      "notifications.sqlite",
      "access.sqlite",
      "bots.sqlite",
      "workspace-replica.sqlite",
    ]);
    expect(result.appliedCount).toBeGreaterThan(0);
    expect(result.durationMs).toBeGreaterThan(2_000);
    expect(progressEvents.length).toBeGreaterThan(0);
    expect(progressEvents.every((event) => event.elapsedMs > 2_000)).toBe(true);
  });

  test("skips absent stores without creating new database files", () => {
    const stateDir = join(root, "empty-state");
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });

    const result = migrateStateDirectoryStores({ stateDirectory: stateDir });
    expect(result.migratedStores).toEqual([]);
    expect(result.appliedCount).toBe(0);
  });
});
