import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { runCompanion, runCompanionToExit, runStatus } from "./companion-fixture.ts";

// Only one Companion runs per state directory (ADR-0006): when two CLI Companions share
// a state directory, the second exits with an error naming the holder, and `sigo status`
// shows the lock holder. Requires neither a running core nor a relay.

let root: string;
let env: NodeJS.ProcessEnv;

test.beforeEach(() => {
  root = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "sigo-single-"));
  env = {
    PATH: process.env.PATH,
    HOME: root,
    SIGO_STATE_DIR: join(root, "state"),
    HC_SOCKET: join(root, "missing-core.sock"),
  };
});

test.afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("second CLI Companion exits with holder details when one is already running; status shows holder", async () => {
  expect(runStatus(env).output).toContain("Companion is not running.");

  const first = runCompanion(env);
  try {
    await first.origin;
    await expect.poll(first.output).toContain("Could not connect to core (HC_SOCKET).");
    const second = runCompanionToExit(env);
    expect(second.code).not.toBe(0);
    expect(second.output).toContain(
      `Companion is already running on this computer: CLI (PID ${first.pid},`,
    );

    expect(runStatus(env).output).toContain(`Companion is running: CLI (PID ${first.pid},`);
  } finally {
    await first.stop();
  }

  expect(runStatus(env).output).toContain("Companion is not running.");
  // Once the first exits, the lock is released and another Companion can start.
  const again = runCompanion(env);
  try {
    await again.origin;
  } finally {
    await again.stop();
  }
});
