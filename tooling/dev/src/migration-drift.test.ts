import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  parseMigrationDrift,
  readMigrationDrift,
  renderMigrationDrift,
} from "./migration-drift.ts";

// Checks printed by the compiled `sigo doctor --offline --json` with changed ledgers (SIGO-1162 evidence).
const doctorOutput = JSON.stringify({
  schemaVersion: 1,
  type: "doctor",
  checks: [
    {
      id: "daemon",
      status: "pass",
      code: "running",
      message: "The Host daemon responded on its native socket.",
    },
    {
      id: "bots_store",
      status: "fail",
      code: "store_degraded",
      message:
        "Module 'bots_store' is degraded: Migration drift in namespace 'bots' at version 3: expected create_bot_tasks_runs_and_delegated_tables, found add_inbox_columns.",
      next: "sigo daemon stop && mv '/s/bots.sqlite' '/s/bots.sqlite.drift' && sigo daemon start",
    },
    {
      id: "environment_store",
      status: "fail",
      code: "store_degraded",
      message:
        "Module 'environment_store' is degraded: Could not read environment.sqlite: Migration drift in namespace 'environment' at version 1: expected bdc10229, found no migration. To start with an empty store and keep the old file, run: sigo daemon stop && mv '/s/environment.sqlite' '/s/environment.sqlite.drift' && sigo daemon start",
      next: "sigo daemon stop",
    },
    {
      id: "notifications",
      status: "fail",
      code: "store_degraded",
      message: "Module 'notifications' is degraded: database disk image is malformed",
      next: "sigo daemon logs",
    },
  ],
});

const drift = (namespace: string, version: number, expected: string, actual: string) => ({
  namespace,
  version,
  expected,
  actual,
});
const bots = drift("bots", 3, "create_bot_tasks_runs_and_delegated_tables", "add_inbox_columns");
const environment = drift("environment", 1, "bdc10229", "no migration");

let root: string | undefined;
afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

test("reads every Migration drift out of the Host daemon's report and nothing else", () => {
  expect(parseMigrationDrift(doctorOutput)).toEqual([bots, environment]);
});

test.each(["", "not json", "[]", '{"type":"doctor"}'])("reports no drift for %j", (output) => {
  expect(parseMigrationDrift(output)).toEqual([]);
});

test("reads the report although doctor exits non-zero for a degraded module", async () => {
  root = mkdtempSync(join(tmpdir(), "sigo-drift-"));
  const binary = join(root, "sigo");
  writeFileSync(join(root, "report.json"), doctorOutput);
  writeFileSync(
    binary,
    `#!/bin/sh\n[ "$*" = "doctor --offline --json" ] || exit 2\ncat "${root}/report.json"\nexit 1\n`,
  );
  chmodSync(binary, 0o755);
  await expect(readMigrationDrift(binary, process.env)).resolves.toEqual([bots, environment]);
  await expect(readMigrationDrift(join(root, "missing"), process.env)).resolves.toEqual([]);
});

const persistent = { stateDirectory: "/repo/.scratch/dev/state", temporary: false, argv: [] };

test("prints the namespace, version, expected, actual and a command to copy", () => {
  const text = renderMigrationDrift([bots], persistent);
  expect(text).toContain("bots, version 3");
  expect(text).toContain("expected create_bot_tasks_runs_and_delegated_tables");
  expect(text).toContain("found    add_inbox_columns");
  expect(text.split("\n")).toContain("  pnpm dev --reset-state bots");
});

test("names the other data that the reset of a shared database deletes", () => {
  const text = renderMigrationDrift([bots], persistent);
  expect(text).toContain("/repo/.scratch/dev/state/bots.sqlite");
  for (const namespace of ["connectors", "model-access", "routines", "skills", "tasks"])
    expect(text).toContain(namespace);
});

test("one command keeps the launch options and resets every drifted database once", () => {
  const skills = drift("skills", 1, "create_skills_tables", "other");
  const text = renderMigrationDrift([bots, skills, environment], {
    ...persistent,
    argv: ["--", "--core", "/tmp/my core.sock", "--login", "--reset-state", "access"],
  });
  expect(text.split("\n")).toContain(
    "  pnpm dev --core '/tmp/my core.sock' --login --reset-state bots --reset-state environment",
  );
});

test("a temporary instance only needs a restart", () => {
  const text = renderMigrationDrift([bots], { ...persistent, temporary: true });
  expect(text).toContain("Start this instance again");
  expect(text).not.toContain("--reset-state");
});

test("a namespace that this launcher does not know gets no reset command", () => {
  const text = renderMigrationDrift([drift("future", 3, "a", "b")], persistent);
  expect(text).toContain("future, version 3");
  expect(text).not.toContain("--reset-state");
  expect(text).toContain("/repo/.scratch/dev/state");
});
