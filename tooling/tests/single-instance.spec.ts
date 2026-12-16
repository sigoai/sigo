import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { runHostDaemon, runHostDaemonToExit, runStatus } from "./host-daemon-fixture.ts";

// Only one Host daemon runs per state directory (ADR-0006): when two CLI Host daemons share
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

test("second CLI Host daemon exits with holder details when one is already running; status shows holder", async () => {
  expect(runStatus(env).output).toContain("Computer service is not running.");

  const first = runHostDaemon(env);
  try {
    await first.origin;
    expect(
      existsSync(join(root, "state", "instance.lock")) ||
        existsSync(join(root, "state", "companion.lock")),
    ).toBe(true);
    await expect.poll(first.output).toContain("Could not connect to core (HC_SOCKET).");
    const second = runHostDaemonToExit(env);
    expect(second.code).not.toBe(0);
    expect(second.output).toContain(
      `Computer service is already running on this computer: CLI (PID ${first.pid},`,
    );

    expect(runStatus(env).output).toContain(`Computer service is running: CLI (PID ${first.pid},`);
  } finally {
    await first.stop();
  }

  expect(runStatus(env).output).toContain("Computer service is not running.");
  // Once the first exits, the lock is released and another Host daemon can start.
  const again = runHostDaemon(env);
  try {
    await again.origin;
  } finally {
    await again.stop();
  }
});
