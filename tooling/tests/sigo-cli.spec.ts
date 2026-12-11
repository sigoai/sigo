import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startCore } from "./core-fixture.ts";
import { runHostDaemon, runSigo } from "./host-daemon-fixture.ts";

// Entry point for the `sigo` command: subcommands login / start / status / devices. With no arguments, it only prints usage and does not start Host daemon.

let root: string;
let env: NodeJS.ProcessEnv;

test.beforeEach(() => {
  root = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "sigo-cli-"));
  env = { PATH: process.env.PATH, HOME: root, SIGO_STATE_DIR: join(root, "state") };
});

test.afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("prints usage and exits non-zero when called with no arguments without starting Host daemon", () => {
  const result = runSigo(env);
  expect(result.code).toBe(1);
  expect(result.output).toContain("Usage: sigo <command>");
  for (const command of ["login", "start", "status", "devices"])
    expect(result.output).toContain(`sigo ${command}`);
  expect(runSigo(env, "status").output).toContain("Computer service is not running.");
});

test("sigo help prints usage and exits 0", () => {
  const result = runSigo(env, "help");
  expect(result.code).toBe(0);
  expect(result.output).toContain("Usage: sigo <command>");
});

test("unknown command fails and prints usage", () => {
  const result = runSigo(env, "serve");
  expect(result.code).toBe(1);
  expect(result.output).toContain("Unknown command: serve");
  expect(result.output).toContain("Usage: sigo <command>");
});

test("sigo start and status report a running service connected to an isolated core", async () => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires isolated herdr-core (set SIGO_TEST_HC).");
  const core = await startCore(join(root, "core"), "sigo-cli-probe");
  const hostDaemonEnv = {
    ...env,
    HC_SOCKET: core.socketPath,
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
  };
  const hostDaemon = runHostDaemon(hostDaemonEnv, 10_000);
  try {
    const origin = await hostDaemon.origin;
    const response = await fetch(origin);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('<div id="root">');
    expect((await fetch(new URL("/appearance-boot.js", origin))).status).toBe(200);
    await expect.poll(hostDaemon.output).toContain("Connected to core");
    expect(runSigo(hostDaemonEnv, "status")).toMatchObject({
      code: 0,
      output: expect.stringContaining("Computer service is running"),
    });
  } finally {
    try {
      await hostDaemon.stop();
    } finally {
      await core.stop();
    }
  }
});
