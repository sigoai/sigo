import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { startCore } from "./core-fixture.ts";
import { runHostDaemon, runSigo, runSigoCapture } from "./host-daemon-fixture.ts";
import { connectProtoLocalDaemon } from "./proto-backend/local-client.ts";

// Public CLI contract exercised against the standalone executable.

let root: string;
let env: NodeJS.ProcessEnv;

test.beforeEach(() => {
  root = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "sigo-cli-"));
  env = { PATH: process.env.PATH, HOME: root, SIGO_STATE_DIR: join(root, "state") };
});

test.afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

test("bare sigo shows the local computer and common commands", () => {
  const result = runSigo(env);
  expect(result.code).toBe(0);
  expect(result.output).toContain("Computer service is not running.");
  expect(result.output).toContain("sigo daemon run");
});

test("completion remains available with no account, cache, or Service", () => {
  const offline = { ...env, SIGO_SERVICE_ORIGIN: "http://127.0.0.1:1" };
  expect(runSigoCapture(offline, ["__complete", "bash", "computer", "view", ""])).toMatchObject({
    code: 0,
    stdout: "",
    stderr: "",
  });
  for (const shell of ["bash", "zsh", "fish"]) {
    const script = runSigoCapture(offline, ["completion", shell]);
    expect(script.code).toBe(0);
    expect(script.stdout).toContain("__complete");
    const json = runSigoCapture(offline, ["completion", shell, "--json"]);
    expect(JSON.parse(json.stdout)).toMatchObject({
      schemaVersion: 1,
      type: "completion",
      shell,
      script: script.stdout,
    });
  }
});

test("help and usage errors use the JSON contract on stdout", () => {
  const help = runSigoCapture(env, ["--help", "--json"]);
  expect(help.code).toBe(0);
  expect(JSON.parse(help.stdout)).toMatchObject({ schemaVersion: 1, type: "help" });
  const typo = runSigoCapture(env, ["stats", "--json"]);
  expect(typo.code).toBe(2);
  expect(JSON.parse(typo.stdout)).toMatchObject({
    schemaVersion: 1,
    type: "error",
    error: { code: "usage", next: "sigo --help" },
  });
  expect(runSigo(env, "stats").output).toContain("Did you mean status");
  const open = runSigoCapture(env, ["open", "--print", "--json"]);
  expect(open.code, open.output).toBe(0);
  // Desktop installs on macOS only, so the link is for the browser elsewhere.
  expect(JSON.parse(open.stdout)).toMatchObject({
    schemaVersion: 1,
    ...(process.platform === "darwin"
      ? { type: "open", url: "sigo://open" }
      : { type: "web_open", url: "https://sigo.sh/?service=https%3A%2F%2Fapi.sigo.sh" }),
  });
  expect(runSigo(env, "inbox", "--json")).toMatchObject({ code: 5 });
});

test("terminal attach requires an interactive terminal and reports structured usage errors", () => {
  const result = runSigoCapture(env, ["terminal", "attach", "--json"]);
  expect(result.code, result.output).toBe(2);
  expect(JSON.parse(result.stdout)).toMatchObject({
    schemaVersion: 1,
    type: "error",
    error: { code: "usage", message: "Terminal attach requires a TTY on stdin." },
  });
});

test("device configuration has versioned output and requires confirmation outside a terminal", () => {
  const redirect = runSigoCapture(env, ["device", "approval", "off", "--json"]);
  expect(redirect.code).toBe(2);
  expect(JSON.parse(redirect.stdout)).toMatchObject({
    schemaVersion: 1,
    type: "error",
    error: { code: "usage", next: "sigo device approval off --yes" },
  });
  const enable = runSigoCapture(env, ["device", "approval", "on", "--json"]);
  expect(enable.code).toBe(0);
  expect(JSON.parse(enable.stdout)).toEqual({
    schemaVersion: 1,
    type: "device_policy",
    policy: "approve",
  });
  const list = runSigoCapture(env, ["device", "list", "--json"]);
  expect(JSON.parse(list.stdout)).toEqual({
    schemaVersion: 1,
    type: "devices",
    policy: "approve",
    devices: [],
    pending: [],
    revoked: [],
  });
  expect(runSigo(env, "device", "revoke").code).toBe(2);
  expect(runSigoCapture(env, ["devices", "--json"]).stdout).toBe(list.stdout);
});

test("foreground daemon serves its Unix socket, reports the real core, and releases its lock", async () => {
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
  const hostDaemon = runHostDaemon(hostDaemonEnv, 10_000, true);
  try {
    const socket = await hostDaemon.origin;
    expect(JSON.parse(hostDaemon.output())).toMatchObject({
      schemaVersion: 1,
      type: "daemon_ready",
      socket,
      core: { state: "reachable", source: { kind: "explicit" } },
    });
    const client = await connectProtoLocalDaemon(join(root, "state"), { socketPath: socket });
    let environmentId: string;
    try {
      const { daemon } = await client.hello();
      expect(daemon?.pid).toBe(hostDaemon.pid);
      environmentId = daemon?.environmentId ?? "";
      expect(environmentId).toBeTruthy();
    } finally {
      client.close();
    }
    const status = runSigoCapture(hostDaemonEnv, ["status", "--json"]);
    expect(status.code).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({
      schemaVersion: 1,
      type: "status",
      holder: { host: "cli", pid: hostDaemon.pid },
    });
    const open = runSigoCapture(hostDaemonEnv, ["open", "--print", "--json"]);
    // The browser reaches a Computer through an account, and nobody is signed in here.
    expect(open.code, open.output).toBe(process.platform === "darwin" ? 0 : 3);
    expect(JSON.parse(open.stdout)).toMatchObject({
      schemaVersion: 1,
      ...(process.platform === "darwin"
        ? {
            type: "open",
            url: `sigo://workbench/computers/${encodeURIComponent(environmentId)}`,
          }
        : { type: "error", error: { code: "sign_in_required", next: "sigo login" } }),
    });
    const contender = runSigoCapture(hostDaemonEnv, ["daemon", "run", "--json"]);
    expect(contender.code).toBe(1);
    expect(JSON.parse(contender.stdout)).toMatchObject({
      schemaVersion: 1,
      type: "error",
      error: {
        code: "failed",
        message: expect.stringContaining("Computer service is already running"),
      },
    });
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
  expect(runSigo(hostDaemonEnv, "status").output).toContain("Computer service is not running.");
});
