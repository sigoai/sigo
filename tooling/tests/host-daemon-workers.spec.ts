import { chmodSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { environmentSocketPath } from "../../apps/host-daemon/src/protocol-socket-path.ts";
import { ownerDevicesSchema } from "../../contexts/access/src/contract.ts";
import { terminalDirectorySchema } from "../../contexts/terminals/src/contract.ts";
import { captureScreen, cleanUp, coreRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { createDevice, openTestChannel } from "./environment-client.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { openDeviceRecords, openRecordsChannel, type RecordsChannel } from "./records-channel.ts";
import { activeWorkerPids } from "./worker-upgrade-fixture.ts";

test("a crashed runtime worker restarts independently of the Computer service", async () => {
  const home = mkdtempSync(join(tmpdir(), "sigo-workers-"));
  const stateDirectory = join(home, "state");
  const env = { PATH: process.env.PATH, HOME: home, SIGO_STATE_DIR: stateDirectory };
  const daemon = runHostDaemon(env, 20_000);
  try {
    const origin = await daemon.origin;
    const opened = runSigoCapture(env, ["open", "--print", "--json"]);
    const token = new URL(JSON.parse(opened.stdout).url).searchParams.get("token");
    const session = await fetch(new URL("/api/local/session", origin), {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ token: token }),
    });
    const cookie = session.headers.getSetCookie()[0]?.split(";")[0];
    if (!cookie) throw new Error("Local owner cookie unavailable");
    const listBots = () =>
      fetch(new URL("/api/bots", origin), {
        method: "POST",
        headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
        body: "{}",
      });
    const activePids = () => activeWorkerPids(daemon.output(), "Runtime");

    // On-demand Runtime stays stopped at boot until a Bot/Routine request arrives.
    expect(activePids()).toEqual([]);
    expect((await listBots()).status).toBe(200);
    await expect.poll(() => activePids().length, { timeout: 5_000 }).toBe(1);
    const [pid] = activePids();
    if (!pid || pid === daemon.pid) throw new Error("Runtime must run as a separate process");
    process.kill(pid, "SIGSTOP");
    try {
      const response = await fetch(origin);
      expect(response.status).toBe(200);
      expect(runSigoCapture(env, ["status", "--json"]).stdout).toContain(`"pid":${daemon.pid}`);
      await expect(
        fetch(new URL("/api/bots", origin), {
          method: "POST",
          headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json" },
          body: "{}",
          signal: AbortSignal.timeout(250),
        }),
      ).rejects.toThrow();
    } finally {
      process.kill(pid, "SIGKILL");
    }
    await expect.poll(daemon.output, { timeout: 5_000 }).toContain("Runtime worker exited");
    // Next Bot request restarts Runtime cleanly with a new PID.
    expect((await listBots()).status).toBe(200);
    await expect.poll(() => activePids().length, { timeout: 12_000 }).toBe(2);
    expect(activePids()[1]).not.toBe(pid);
    expect(runSigoCapture(env, ["status", "--json"]).stdout).toContain(`"pid":${daemon.pid}`);
  } finally {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test("the CLI routes active device policy changes through the owner socket", async () => {
  const home = mkdtempSync(join(tmpdir(), "sigo-cli-access-"));
  const stateDirectory = join(home, "state");
  const env = { PATH: process.env.PATH, HOME: home, SIGO_STATE_DIR: stateDirectory };
  const daemon = runHostDaemon(env, 20_000);
  try {
    const owner = await localOwnerFetch(stateDirectory, await daemon.origin);
    const socket = realpathSync(environmentSocketPath(stateDirectory));
    chmodSync(socket, 0o400);
    try {
      const unavailable = runSigoCapture(env, ["device", "approval", "on", "--json"]);
      expect(unavailable.code).toBe(5);
    } finally {
      chmodSync(socket, 0o600);
    }
    expect(await (await owner("/api/access/devices")).json()).toMatchObject({ policy: "trust" });
    const success = runSigoCapture(env, ["device", "approval", "on", "--json"]);
    expect(success.code).toBe(0);
    expect(await (await owner("/api/access/devices")).json()).toMatchObject({ policy: "approve" });
  } finally {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test("the same local and encrypted Relay terminal streams survive Runtime worker failure", async ({
  browser,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC and the isolated PTY probe.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-relay-worker-");
  const core = await startCore(join(root, "core"), "relay-worker-probe");
  let linked: LinkedEnvironment | undefined;
  let channel: RecordsChannel | undefined;
  let local: RecordsChannel | undefined;
  try {
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
      env: { SIGO_RUNTIME_IDLE_MS: "2500" },
    });
    const { hostDaemon, target } = linked;
    const origin = await hostDaemon.origin;
    const owner = await localOwnerFetch(join(root, "state"), origin);
    const directory = terminalDirectorySchema.parse(await (await owner("/api/terminals")).json());
    const coreId = directory.cores[0]?.coreId;
    if (!coreId) throw new Error("Missing isolated core.");
    const reference = { environmentId: target.environmentId, coreId, address: "t7" };
    const device = await createDevice();
    const session = await linked.trust(device);
    const opened = await openDeviceRecords(target, device, session);
    expect(opened.status).toBe(200);
    channel = opened.channel;
    if (!channel) throw new Error("Missing Relay terminal channel.");
    const live = channel;
    local = await openRecordsChannel(origin, owner.cookie);
    const localLive = local;
    live.send({ kind: "mount", mountId: 1, visible: true, reference });
    localLive.send({ kind: "mount", mountId: 1, visible: true, reference });
    await expect.poll(() => live.output(1).toString()).toContain("KEYS[]");
    await expect.poll(() => localLive.output(1).toString()).toContain("KEYS[]");
    const before = await core.probe();
    const runtimePids = () => activeWorkerPids(hostDaemon.output(), "Runtime");
    // Access, Streams, Relay, and Workspace replica run inside the single resident Host daemon process (SIGO-769).
    expect(activeWorkerPids(hostDaemon.output(), "Streams")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Relay")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Access")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Replica")).toEqual([]);
    // On-demand Runtime stays stopped until Bot/Routine demand wakes it.
    expect(runtimePids()).toEqual([]);
    expect((await owner("/api/bots")).status).toBe(200);
    await expect.poll(runtimePids).toHaveLength(1);
    const [runtimePid] = runtimePids();
    if (!runtimePid) throw new Error("Missing Runtime worker PID.");
    process.kill(runtimePid, "SIGSTOP");
    try {
      await coreRpc(core.socketPath, "terminal.send", {
        terminal: "t7",
        text: "r",
        force: true,
        wait: false,
      });
      await expect.poll(() => live.output(1).toString()).toContain("KEYS[720d]");
      await expect.poll(() => localLive.output(1).toString()).toContain("KEYS[720d]");
    } finally {
      process.kill(runtimePid, "SIGKILL");
    }
    await expect.poll(hostDaemon.output).toContain("Runtime worker exited");
    // Existing local and Relay terminals remain usable while Runtime is crashed/stopped.
    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "s",
      force: true,
      wait: false,
    });
    await expect.poll(() => live.output(1).toString()).toContain("KEYS[720d730d]");
    await expect.poll(() => localLive.output(1).toString()).toContain("KEYS[720d730d]");
    // Subsequent Bot demand restarts Runtime cleanly and then returns to idle exit.
    expect((await owner("/api/bots")).status).toBe(200);
    await expect.poll(runtimePids).toHaveLength(2);
    expect(runtimePids()[1]).not.toBe(runtimePid);
    expect(activeWorkerPids(hostDaemon.output(), "Streams")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Relay")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Access")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Replica")).toEqual([]);
    await expect
      .poll(hostDaemon.output, { timeout: 10_000 })
      .toContain("Runtime worker idle; stopped");
    expect((await core.probe()).pid).toBe(before.pid);
  } finally {
    channel?.close();
    local?.close();
    await cleanUp(
      () => linked?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("CLI revoke fences a live Relay stream and pre-revocation terminal cursors", async ({
  browser,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC and the isolated PTY probe.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-revoke-fence-");
  const core = await startCore(join(root, "core"), "revoke-fence-probe");
  let linked: LinkedEnvironment | undefined;
  let channel: RecordsChannel | undefined;
  try {
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const { env, hostDaemon, target } = linked;
    const owner = await localOwnerFetch(join(root, "state"), await hostDaemon.origin);
    const directory = terminalDirectorySchema.parse(await (await owner("/api/terminals")).json());
    const coreId = directory.cores[0]?.coreId;
    if (!coreId) throw new Error("Missing isolated core.");

    const device = await createDevice();
    const session = await linked.trust(device, { name: "Revoked device", kind: "browser" });
    const state = ownerDevicesSchema.parse(await (await owner("/api/access/devices")).json());
    const id = state.devices.find(({ name }) => name === "Revoked device")?.id;
    if (!id) throw new Error("Missing trusted device.");
    const opened = await openDeviceRecords(target, device, session);
    channel = opened.channel;
    if (!channel) throw new Error("Missing Relay terminal channel.");
    const live = channel;
    live.send(
      {
        kind: "mount",
        mountId: 1,
        visible: true,
        reference: { environmentId: target.environmentId, coreId, address: "t7" },
      },
      { kind: "take", mountId: 1, rows: 24, cols: 80, takeId: 1 },
    );
    const control = await live.control(1, 1);
    expect(control).toMatchObject({ take: "taken", owner: "self" });

    const reference = { environmentId: target.environmentId, coreId, address: "t7" };
    const archived = (await openDeviceRecords(target, device, session)).channel;
    if (!archived) throw new Error("Missing archival terminal stream.");
    archived.send({ kind: "mount", mountId: 1, visible: true, reference, resume: {} });
    await expect.poll(() => archived.output(1).toString()).toContain("KEYS[]");
    const started = archived.records.find((record) => record.kind === "resume_started");
    if (!started) throw new Error("Missing archival cursor.");
    const cursor = { id: started.id, offset: archived.output(1).length };
    archived.close();
    await archived.closed;

    const result = runSigoCapture(env, ["device", "revoke", id, "--yes", "--json"]);
    expect(result.code, result.output).toBe(0);

    live.send({ kind: "input", mountId: 1, epoch: control.epoch, seq: 1, data: Buffer.from("x") });
    await live.closed;
    await session.closed;
    const revoked = await openTestChannel(target, device);
    expect(revoked.status.status).toBe("revoked");
    await revoked.session.closed;
    // A core-side marker confirms the stale input did not reach the PTY before it.
    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "s",
      force: true,
      wait: false,
    });
    await expect.poll(async () => (await core.probe()).keys).toBe("730d");
    const restored = runSigoCapture(env, ["device", "restore", id, "--json"]);
    expect(restored.code, restored.output).toBe(0);
    const reenrolled = await linked.trust(device);
    const replacement = (await openDeviceRecords(target, device, reenrolled)).channel;
    if (!replacement) throw new Error("Missing terminal stream after device re-enrollment.");
    replacement.send({ kind: "mount", mountId: 1, visible: true, reference, resume: { cursor } });
    await expect.poll(() => replacement.output(1).toString()).toContain("KEYS[730d]");
    const resumed = replacement.records.find((record) => record.kind === "resume_started");
    expect(resumed).toMatchObject({ snapshot: true, offset: 0 });
    expect(resumed?.id).not.toBe(cursor.id);
    replacement.close();
    reenrolled.close();
  } finally {
    channel?.close();
    await cleanUp(
      () => linked?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("full Host daemon restart preserves the trusted Relay workbench terminal and original Core PTY", async ({
  browser,
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC and the isolated PTY probe.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-relay-restart-");
  const core = await startCore(join(root, "core"), "relay-restart-probe");
  let linked: LinkedEnvironment | undefined;
  let remote: RecordsChannel | undefined;
  let resumed: RecordsChannel | undefined;
  try {
    await seedSinglePaneSpace(core.socketPath);
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
    });
    const { hostDaemon, target } = linked;
    const origin = await hostDaemon.origin;
    const owner = await localOwnerFetch(join(root, "state"), origin);
    const directory = terminalDirectorySchema.parse(await (await owner("/api/terminals")).json());
    const coreId = directory.cores[0]?.coreId;
    if (!coreId) throw new Error("Missing isolated core.");
    const reference = { environmentId: target.environmentId, coreId, address: "t7" };

    const device = await createDevice();
    const session = await linked.trust(device);
    remote = (await openDeviceRecords(target, device, session)).channel;
    if (!remote) throw new Error("Missing Relay terminal channel.");
    const initial = remote;
    initial.send({ kind: "mount", mountId: 1, visible: true, reference, resume: {} });
    await expect.poll(() => initial.output(1).toString()).toContain("KEYS[]");
    const started = initial.records.find((record) => record.kind === "resume_started");
    if (!started) throw new Error("Missing Relay terminal cursor.");

    const screen = await captureScreen(page);
    await linked.signIn(page);
    await page.goto(linked.remoteHref);
    await page.getByRole("link", { name: "relay-restart-probe" }).click();
    await linked.confirmDevices(page);
    await expect.poll(screen).toContain("KEYS[]");

    // Access, Streams, Relay, and Replica remain in-process inside the single resident daemon (SIGO-769).
    expect(activeWorkerPids(hostDaemon.output(), "Access")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Relay")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Streams")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Replica")).toEqual([]);

    const beforeDaemonPid = hostDaemon.pid;
    const corePid = (await core.probe()).pid;
    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "f",
      force: true,
      wait: false,
    });
    await expect.poll(() => initial.output(1).toString()).toContain("KEYS[660d]");
    await expect.poll(screen).toContain("KEYS[660d]");
    const cursor = { id: started.id, offset: initial.output(1).length };

    // Full Host daemon restart replaces legacy hot-worker promotion (ADR-0067, SIGO-770).
    await linked.restartHostDaemon();
    expect(linked.hostDaemon.pid).not.toBe(beforeDaemonPid);
    expect(activeWorkerPids(linked.hostDaemon.output(), "Access")).toEqual([]);
    expect(activeWorkerPids(linked.hostDaemon.output(), "Relay")).toEqual([]);
    expect(activeWorkerPids(linked.hostDaemon.output(), "Streams")).toEqual([]);
    expect(activeWorkerPids(linked.hostDaemon.output(), "Replica")).toEqual([]);

    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "s",
      force: true,
      wait: false,
    });

    // Existing Relay workbench auto-reconnects without manual reload and attaches to the same Core PTY.
    await expect.poll(screen, { timeout: 10_000 }).toContain("KEYS[660d730d]");

    // Persisted trusted device reopens a Relay stream and recovers via fresh snapshot after daemon restart.
    resumed = (await openDeviceRecords(target, device, null)).channel;
    if (!resumed) throw new Error("Could not resume using the persisted trusted device.");
    const after = resumed;
    after.send({ kind: "mount", mountId: 1, visible: true, reference, resume: { cursor } });
    await expect.poll(() => after.output(1).toString()).toContain("KEYS[660d730d]");
    const resumedStart = after.records.find((record) => record.kind === "resume_started");
    expect(resumedStart).toMatchObject({ snapshot: true, offset: 0 });
    expect(resumedStart?.id).not.toBe(cursor.id);

    const viewport = page.getByRole("region", { name: "Terminal screen" });
    await viewport.click();
    await page.keyboard.type("ab");
    await expect
      .poll(async () => (await core.probe()).keys, { timeout: 10_000 })
      .toBe("660d730d6162");
    expect((await core.probe()).pid).toBe(corePid);
  } finally {
    remote?.close();
    resumed?.close();
    await cleanUp(
      () => linked?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
