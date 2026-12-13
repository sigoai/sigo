import { chmodSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { environmentSocketPath } from "../../apps/host-daemon/src/protocol-socket-path.ts";
import { ownerDevicesSchema } from "../../contexts/access/src/contract.ts";
import { terminalDirectorySchema } from "../../contexts/terminals/src/contract.ts";
import { captureScreen, cleanUp, coreRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { createDevice, environmentRequest, proveDevice } from "./environment-client.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { openDeviceRecords, openRecordsChannel, type RecordsChannel } from "./records-channel.ts";
import { activeWorkerPids, stageWorkerRelease } from "./worker-upgrade-fixture.ts";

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
    const streams = activeWorkerPids(hostDaemon.output(), "Streams");
    const relay = activeWorkerPids(hostDaemon.output(), "Relay");
    expect(streams).toHaveLength(1);
    expect(relay).toHaveLength(1);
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
    expect(activeWorkerPids(hostDaemon.output(), "Streams")).toEqual(streams);
    expect(activeWorkerPids(hostDaemon.output(), "Relay")).toEqual(relay);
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

test("CLI revoke fences a live Relay stream and proofs issued before revocation", async ({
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

    const observe = await proveDevice(target, device, "observe", session);
    const push = {
      ...(await proveDevice(target, device, "push-register", session)),
      registration: crypto.randomUUID(),
      encryptionKey: Buffer.alloc(32, 7).toString("base64"),
      token: "ExpoPushToken[revoke-fence]",
      platform: "ios",
    };
    const result = runSigoCapture(env, ["device", "revoke", id, "--yes", "--json"]);
    expect(result.code, result.output).toBe(0);

    live.send({ kind: "input", mountId: 1, epoch: control.epoch, seq: 1, data: Buffer.from("x") });
    await expect.poll(() => live.records).toContainEqual({ kind: "end", reason: "access_revoked" });
    // Relay returns 502 when the upstream WebSocket refuses an upgrade.
    expect((await openDeviceRecords(target, null, session, observe)).status).toBe(502);
    expect((await environmentRequest(target, "/api/push/register", push, session)).status).toBe(
      401,
    );
    // A core-side marker confirms the stale input did not reach the PTY before it.
    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "s",
      force: true,
      wait: false,
    });
    await expect.poll(async () => (await core.probe()).keys).toBe("730d");
  } finally {
    channel?.close();
    await cleanUp(
      () => linked?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("Access recovery discards old proofs and resumes Relay output without moving Core or owner streams", async ({
  browser,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC and the isolated PTY probe.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-access-recovery-");
  const core = await startCore(join(root, "core"), "access-recovery-probe");
  let linked: LinkedEnvironment | undefined;
  let remote: RecordsChannel | undefined;
  let local: RecordsChannel | undefined;
  let resumed: RecordsChannel | undefined;
  try {
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const { env, hostDaemon, target } = linked;
    const origin = await hostDaemon.origin;
    const owner = await localOwnerFetch(join(root, "state"), origin);
    const directory = terminalDirectorySchema.parse(await (await owner("/api/terminals")).json());
    const coreId = directory.cores[0]?.coreId;
    if (!coreId) throw new Error("Missing isolated core.");
    const reference = { environmentId: target.environmentId, coreId, address: "t7" };
    const device = await createDevice();
    const session = await linked.trust(device);
    const open = await openDeviceRecords(target, device, session);
    remote = open.channel;
    if (!remote) throw new Error("Missing Relay terminal channel.");
    const before = remote;
    local = await openRecordsChannel(origin, owner.cookie);
    const ownerChannel = local;
    before.send({ kind: "mount", mountId: 1, visible: true, reference, resume: {} });
    ownerChannel.send({ kind: "mount", mountId: 1, visible: true, reference });
    await expect.poll(() => before.output(1).toString()).toContain("KEYS[]");
    await expect.poll(() => ownerChannel.output(1).toString()).toContain("KEYS[]");
    const started = before.records.find((record) => record.kind === "resume_started");
    if (!started) throw new Error("Missing Relay terminal cursor.");
    const oldProof = await proveDevice(target, device, "observe", session);
    const accessPids = () => activeWorkerPids(hostDaemon.output(), "Access");
    const [accessPid] = accessPids();
    if (!accessPid || accessPid === hostDaemon.pid)
      throw new Error("Missing separate Access worker.");
    const serving = () =>
      (["Runtime", "Relay", "Streams"] as const).map((role) =>
        activeWorkerPids(hostDaemon.output(), role),
      );
    const peers = serving();
    const corePid = (await core.probe()).pid;

    process.kill(accessPid, "SIGSTOP");
    try {
      const challenge = await environmentRequest(
        target,
        "/api/challenge",
        { purpose: "observe" },
        session,
      );
      expect(challenge).toMatchObject({ status: 503, body: { error: "access_unavailable" } });
      expect((await owner("/api/terminals")).status).toBe(200);
      await coreRpc(core.socketPath, "terminal.send", {
        terminal: "t7",
        text: "r",
        force: true,
        wait: false,
      });
      await expect.poll(() => before.output(1).toString()).toContain("KEYS[720d]");
      await expect.poll(() => ownerChannel.output(1).toString()).toContain("KEYS[720d]");
    } finally {
      process.kill(accessPid, "SIGKILL");
    }
    const cursor = { id: started.id, offset: before.output(1).length };
    await expect.poll(accessPids).toHaveLength(2);
    expect(accessPids()[1]).not.toBe(accessPid);
    expect(serving()).toEqual(peers);
    expect(runSigoCapture(env, ["status", "--json"]).stdout).toContain(`"pid":${hostDaemon.pid}`);
    expect((await openDeviceRecords(target, null, session, oldProof)).status).toBe(502);
    expect(before.records.filter((record) => record.kind === "end")).toEqual([]);

    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "s",
      force: true,
      wait: false,
    });
    await expect.poll(() => ownerChannel.output(1).toString()).toContain("KEYS[720d730d]");
    const reopened = await openDeviceRecords(target, device, session);
    resumed = reopened.channel;
    if (!resumed) throw new Error("Failed to resume the Relay terminal channel.");
    const after = resumed;
    after.send({ kind: "mount", mountId: 1, visible: true, reference, resume: { cursor } });
    await expect.poll(() => after.output(1).toString()).toContain("KEYS[720d730d]");
    expect(after.records).toContainEqual({
      kind: "resume_started",
      mountId: 1,
      ...cursor,
      snapshot: false,
    });
    expect(
      after
        .output(1)
        .toString()
        .match(/KEYS\[720d730d\]/g),
    ).toHaveLength(1);
    expect(after.output(1).toString()).not.toContain("KEYS[720d]");
    expect((await core.probe()).pid).toBe(corePid);
  } finally {
    remote?.close();
    local?.close();
    resumed?.close();
    await cleanUp(
      () => linked?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("linked worker promotion retains Relay on rollback and resumes the trusted terminal on cutover", async ({
  browser,
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC and the isolated PTY probe.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-access-upgrade-");
  const core = await startCore(join(root, "core"), "access-upgrade-probe");
  let linked: LinkedEnvironment | undefined;
  let remote: RecordsChannel | undefined;
  let resumed: RecordsChannel | undefined;
  try {
    await seedSinglePaneSpace(core.socketPath);
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
      env: { SIGO_DAEMON_MANAGED: "1" },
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
    const screen = await captureScreen(page);
    await linked.signIn(page);
    await page.goto(linked.remoteHref);
    await page.getByRole("link", { name: "access-upgrade-probe" }).click();
    await linked.confirmDevices(page);
    await expect.poll(screen).toContain("KEYS[]");
    await page.evaluate(() => {
      const notices: string[] = [];
      Reflect.set(globalThis, "relayUpgradeNotices", notices);
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            const text = node.textContent ?? "";
            if (/Reconnecting|Connection lost/i.test(text)) notices.push(text);
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    const started = initial.records.find((record) => record.kind === "resume_started");
    if (!started) throw new Error("Missing Relay terminal cursor.");
    const accessPids = () => activeWorkerPids(hostDaemon.output(), "Access");
    const [baseline] = accessPids();
    expect(baseline).toBeDefined();
    const relayPids = activeWorkerPids(hostDaemon.output(), "Relay");
    const corePid = (await core.probe()).pid;
    const compatibleProof = await proveDevice(target, device, "observe", session);
    stageWorkerRelease(root, "legacy-access", "missing-storage");
    await expect.poll(hostDaemon.output).toContain("The Access schema changed");
    expect(accessPids()).toEqual([baseline]);
    const stillTrusted = await openDeviceRecords(target, null, session, compatibleProof);
    expect(stillTrusted.channel).toBeDefined();
    stillTrusted.channel?.close();

    const beforeFailure = await proveDevice(target, device, "observe", session);
    stageWorkerRelease(root, "access-fault", "activation-fails");
    await expect
      .poll(hostDaemon.output)
      .toContain("Runtime worker upgrade rolled back: Worker /activate failed (503).");
    await expect.poll(accessPids).toEqual([baseline, baseline]);
    expect(activeWorkerPids(hostDaemon.output(), "Streams")).toHaveLength(1);
    expect(activeWorkerPids(hostDaemon.output(), "Relay")).toEqual(relayPids);
    expect((await openDeviceRecords(target, null, session, beforeFailure)).status).toBe(502);
    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "f",
      force: true,
      wait: false,
    });
    await expect.poll(() => initial.output(1).toString()).toContain("KEYS[660d]");
    await expect.poll(screen).toContain("KEYS[660d]");
    const beforeSuccess = await proveDevice(target, device, "observe", session);

    const disconnect = initial.closed;
    stageWorkerRelease(root, "access-ready");
    await expect.poll(accessPids).toHaveLength(3);
    expect(accessPids().at(-1)).not.toBe(baseline);
    await disconnect;
    const interruptedAt = performance.now();
    const activeRelayPids = () => activeWorkerPids(hostDaemon.output(), "Relay");
    await expect.poll(activeRelayPids).toHaveLength(2);
    expect(activeRelayPids().at(-1)).not.toBe(relayPids[0]);
    expect((await openDeviceRecords(target, null, session, beforeSuccess)).status).toBe(502);
    const cursor = { id: started.id, offset: initial.output(1).length };
    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "s",
      force: true,
      wait: false,
    });
    resumed = (await openDeviceRecords(target, device, session)).channel;
    if (!resumed) throw new Error("Could not resume using the persisted trusted session.");
    const after = resumed;
    after.send({ kind: "mount", mountId: 1, visible: true, reference, resume: { cursor } });
    await expect.poll(() => after.output(1).toString()).toContain("KEYS[660d730d]");
    const reconnectMs = Math.round(performance.now() - interruptedAt);
    expect(reconnectMs).toBeLessThan(2_000);
    expect(after.records).toContainEqual({
      kind: "resume_started",
      mountId: 1,
      ...cursor,
      snapshot: false,
    });
    expect(
      after
        .output(1)
        .toString()
        .match(/KEYS\[660d730d\]/g),
    ).toHaveLength(1);
    // The browser may resize the PTY after reconnect, causing a fresh redraw of its previous state.
    expect(after.output(1).toString()).not.toContain("KEYS[]");
    await expect.poll(screen, { intervals: [20], timeout: 2_000 }).toContain("KEYS[660d730d]");
    expect(await page.evaluate(() => Reflect.get(globalThis, "relayUpgradeNotices"))).toEqual([]);
    expect((await core.probe()).pid).toBe(corePid);
    await test.info().attach("relay-promotion", {
      body: JSON.stringify({
        reconnectMs,
        relayPids: activeRelayPids(),
      }),
      contentType: "application/json",
    });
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

test("a Service with legacy Relay keeps the old registration during local worker promotion", async ({
  browser,
}) => {
  const root = mkdtempSync("/tmp/sigo-legacy-relay-");
  let linked: LinkedEnvironment | undefined;
  try {
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: join(root, "absent-core.sock"),
      env: { SIGO_DAEMON_MANAGED: "1" },
      legacyRelay: true,
    });
    const { hostDaemon, target } = linked;
    const relayPids = () => activeWorkerPids(hostDaemon.output(), "Relay");
    const accessPids = () => activeWorkerPids(hostDaemon.output(), "Access");
    const runtimePids = () => activeWorkerPids(hostDaemon.output(), "Runtime");
    const oldPids = relayPids();
    expect(oldPids).toHaveLength(1);
    stageWorkerRelease(root, "legacy-relay-compatible");
    await expect.poll(hostDaemon.output).toContain("Keeping the current Relay worker.");
    await expect.poll(accessPids).toHaveLength(2);
    expect(runtimePids()).toEqual([]);
    expect(relayPids()).toEqual(oldPids);
    expect(
      (await environmentRequest(target, "/api/challenge", { purpose: "connect" })).status,
    ).toBe(200);
  } finally {
    await cleanUp(
      () => linked?.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("a release remains eligible when the serving Relay exits during preparation", async ({
  browser,
}) => {
  const root = mkdtempSync("/tmp/sigo-relay-race-");
  let linked: LinkedEnvironment | undefined;
  try {
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: join(root, "absent-core.sock"),
      env: { SIGO_DAEMON_MANAGED: "1" },
    });
    const { hostDaemon, target } = linked;
    const relayPids = () => activeWorkerPids(hostDaemon.output(), "Relay");
    const accessPids = () => activeWorkerPids(hostDaemon.output(), "Access");
    const runtimePids = () => activeWorkerPids(hostDaemon.output(), "Runtime");
    const [servingRelay] = relayPids();
    if (!servingRelay) throw new Error("Missing serving Relay PID.");

    stageWorkerRelease(root, "relay-generation-race", "relay-preparation-paused");
    await expect.poll(() => existsSync(join(root, "relay-preparation-paused"))).toBe(true);
    process.kill(servingRelay, "SIGKILL");
    await expect.poll(hostDaemon.output).toContain("Relay worker exited");
    writeFileSync(join(root, "relay-preparation-proceed"), "");

    await expect.poll(hostDaemon.output).toContain("Relay generation changed during preparation.");
    await expect.poll(relayPids).toHaveLength(3);
    await expect.poll(accessPids).toHaveLength(2);
    expect(runtimePids()).toEqual([]);
    expect(new Set(relayPids()).size).toBe(3);
    expect(
      (await environmentRequest(target, "/api/challenge", { purpose: "connect" })).status,
    ).toBe(200);
  } finally {
    await cleanUp(
      () => linked?.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
