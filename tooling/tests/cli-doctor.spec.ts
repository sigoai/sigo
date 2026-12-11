import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { environmentSocketPath } from "../../apps/host-daemon/src/protocol-client.ts";
import { startProtocolSocket } from "../../apps/host-daemon/src/protocol-socket.ts";
import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

test("doctor reports independent checks for a fresh Computer and leaves it untouched", () => {
  const home = mkdtempSync(join(tmpdir(), "sigo-doctor-"));
  const state = join(home, "state");
  const env = { PATH: process.env.PATH, HOME: home, SIGO_STATE_DIR: state };
  try {
    const result = runSigoCapture(env, ["doctor", "--offline", "--json"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe("");
    expect(JSON.parse(result.stdout)).toMatchObject({
      schemaVersion: 1,
      type: "doctor",
      checks: expect.arrayContaining([
        {
          id: "daemon",
          status: "fail",
          code: "not_running",
          message: expect.any(String),
          next: "sigo daemon install",
        },
        {
          id: "account",
          status: "fail",
          code: "signed_out",
          message: expect.any(String),
          next: "sigo login",
        },
        {
          id: "link",
          status: "fail",
          code: "not_linked",
          message: expect.any(String),
          next: "sigo computer link",
        },
      ]),
    });
    expect(existsSync(state)).toBe(false);
    const human = runSigoCapture(env, ["doctor", "--offline"]);
    expect(human.stdout).toContain("FAIL  Host daemon");
    expect(human.stdout).toContain("sigo daemon install");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

const report = z.object({
  schemaVersion: z.literal(1),
  type: z.literal("doctor"),
  checks: z.array(
    z.object({
      id: z.string(),
      status: z.enum(["pass", "fail", "skip"]),
      code: z.string(),
      message: z.string().min(1),
      next: z.string().min(1).optional(),
    }),
  ),
});

async function runDoctor(env: NodeJS.ProcessEnv, ...flags: string[]) {
  const child = spawn(compiledSigo(), ["doctor", "--json", ...flags], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 8_000,
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const [code]: unknown[] = await once(child, "close");
  expect(stderr).toBe("");
  const { checks } = report.parse(JSON.parse(stdout));
  expect(code).toBe(checks.some((check) => check.status === "fail") ? 1 : 0);
  for (const check of checks) {
    if (check.status !== "pass") expect(check.next, check.id).toBeTruthy();
  }
  return { stdout, checks: Object.fromEntries(checks.map((check) => [check.id, check])) };
}

test("doctor reports live Core, Relay, and signed-in account checks and identifies connection loss", async () => {
  test.setTimeout(60_000);
  const home = mkdtempSync("/tmp/sigo-doctor-health-");
  const state = join(home, "state");
  const core = await startCore(join(home, "core"), "sigo-doctor");
  const { service } = await startLocalService({ webOrigin: "https://web.example.test" });
  const env = {
    PATH: process.env.PATH,
    HOME: home,
    SIGO_STATE_DIR: state,
    SIGO_SERVICE_ORIGIN: service.origin.origin,
    HC_SOCKET: core.socketPath,
    XDG_RUNTIME_DIR: home,
    XDG_CONFIG_HOME: home,
    XDG_STATE_HOME: home,
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: home,
  };
  let host: ReturnType<typeof runHostDaemon> | undefined;
  let serviceStopped = false;
  let coreStopped = false;
  try {
    const account = await createTestAccount(await service.d1(), { name: "Doctor private account" });
    const issued = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${account.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Transient doctor test", expiresInDays: 30 }),
    });
    expect(issued.status).toBe(200);
    const { token } = createdPersonalAccessTokenSchema.parse(await issued.json());
    const automation = { ...env, SIGO_TOKEN: token };
    const link = runSigoCapture(automation, ["computer", "link", "--json"]);
    expect(link.code, link.stdout).toBe(0);
    host = runHostDaemon(env, 10_000, true);
    await host.origin;

    await expect
      .poll(async () => (await runDoctor(automation)).checks.relay?.code, { timeout: 12_000 })
      .toBe("connected");
    const healthy = await runDoctor(automation);
    expect(healthy.checks).toMatchObject({
      daemon: { status: "pass", code: "running" },
      core: { status: "pass", code: "reachable" },
      relay: { status: "pass", code: "connected" },
      account: { status: "pass", code: "signed_in" },
      link: { status: "pass", code: "linked" },
      permissions: { status: "pass", code: "private_socket" },
      version: { status: "pass", code: "compatible" },
    });
    for (const value of [token, account.sessionToken, "Doctor private account", core.socketPath])
      expect(healthy.stdout.includes(value)).toBe(false);

    const socket = environmentSocketPath(state);
    chmodSync(socket, 0o666);
    try {
      const unsafe = await runDoctor(automation, "--offline");
      expect(unsafe.checks).toMatchObject({
        permissions: {
          status: "fail",
          code: "unsafe_mode",
          next: expect.stringContaining("chmod 600"),
        },
        daemon: { status: "skip", code: "blocked_by_permissions" },
        account: { status: "skip", code: "offline" },
        link: { status: "skip", code: "offline" },
      });
    } finally {
      chmodSync(socket, 0o600);
    }

    const stalled = createServer();
    stalled.listen(0, "127.0.0.1");
    try {
      await once(stalled, "listening");
      const address = stalled.address();
      if (!address || typeof address === "string") throw new Error("Expected a loopback port.");
      const timeout = await runDoctor({
        ...automation,
        SIGO_SERVICE_ORIGIN: `http://127.0.0.1:${address.port}`,
      });
      expect(timeout.checks).toMatchObject({
        account: { status: "fail", code: "service_unreachable" },
        link: { status: "fail", code: "service_mismatch" },
        core: { status: "pass", code: "reachable" },
      });
    } finally {
      stalled.closeAllConnections();
      await new Promise<void>((resolve) => stalled.close(() => resolve()));
    }

    await core.stop();
    coreStopped = true;
    await service.dispose();
    serviceStopped = true;
    const stateBefore = readFileSync(join(state, "environment.sqlite"));
    await expect
      .poll(async () => (await runDoctor(automation)).checks.relay?.code, { timeout: 12_000 })
      .toBe("disconnected");
    const disconnected = await runDoctor(automation);
    expect(disconnected.checks).toMatchObject({
      daemon: { status: "pass", code: "running" },
      core: { status: "fail", code: "unreachable", next: "sigo daemon restart" },
      relay: { status: "fail", code: "disconnected", next: "sigo daemon logs" },
      account: { status: "fail", code: "service_unreachable" },
      link: { status: "fail", code: "link_unverified" },
    });
    expect(readFileSync(join(state, "environment.sqlite"))).toEqual(stateBefore);
  } finally {
    await host?.stop();
    if (!coreStopped) await core.stop();
    if (!serviceStopped) await service.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});

test("doctor separates incompatible protocol from an unavailable daemon", async () => {
  const home = mkdtempSync(join(tmpdir(), "sigo-doctor-hello-"));
  const socket = environmentSocketPath(home);
  const stop = await startProtocolSocket(
    home,
    { protocolVersion: [2], appVersion: "2.0.0", features: [] },
    { host: "cli", pid: process.pid, startedAt: Date.now() },
  );
  try {
    const env = { PATH: process.env.PATH, HOME: home, SIGO_STATE_DIR: home };
    const { checks } = await runDoctor(env, "--offline");
    expect(checks).toMatchObject({
      daemon: { status: "pass", code: "running" },
      permissions: { status: "pass", code: "private_socket" },
      version: { status: "fail", code: "update_client", next: "sigo update" },
      core: { status: "skip", code: "daemon_unavailable" },
      relay: { status: "skip", code: "daemon_unavailable" },
    });
  } finally {
    await stop();
    rmSync(socket, { force: true });
    rmSync(home, { recursive: true, force: true });
  }
});
