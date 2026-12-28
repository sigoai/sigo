import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { ownerDevicesSchema } from "../../contexts/access/src/contract.ts";
import { terminalDirectorySchema } from "../../contexts/terminals/src/contract.ts";
import { cleanUp, coreRpc, startCore } from "./core-fixture.ts";
import { createDevice, openTestChannel } from "./environment-client.ts";
import { runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { localOwnerFetch } from "./local-environment.ts";
import {
  clientInstance,
  openDeviceRecords,
  openRecordsChannel,
  type RecordsChannel,
} from "./records-channel.ts";

/** Lists direct child PIDs of `daemonPid` running the on-demand Runtime process (Rust `--internal-runtime` or legacy runtime worker). */
function runtimeChildPids(daemonPid: number | undefined): number[] {
  if (!daemonPid) return [];
  try {
    const out = execFileSync("ps", ["-eo", "pid=,ppid=,args="], {
      encoding: "utf8",
      timeout: 5_000,
    });
    const pids: number[] = [];
    for (const rawLine of out.split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      const match = /^(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
      if (!match) continue;
      const pid = Number(match[1]);
      const ppid = Number(match[2]);
      const args = match[3] ?? "";
      if (ppid !== daemonPid) continue;
      if (
        args.includes("--internal-runtime") ||
        args.includes("--internal-worker runtime") ||
        args.includes("runtime-worker")
      ) {
        pids.push(pid);
      }
    }
    return pids;
  } catch {
    return [];
  }
}

function extractSequenceNumbers(rawOutput: string): number[] {
  const seen: number[] = [];
  for (const match of rawOutput.matchAll(/SEQ:(\d{4}):END/gu)) {
    seen.push(Number(match[1]));
  }
  return seen;
}

// A computer without a Bot lists its Bots without the Runtime (ADR-0118); its Skills are always read there.
const RUNTIME_READ = "/api/skills/list";

test("on-demand Runtime crashes and restarts independently of the Host daemon", async () => {
  const home = mkdtempSync(join(tmpdir(), "sigo-workers-"));
  const stateDirectory = join(home, "state");
  const env = { PATH: process.env.PATH, HOME: home, SIGO_STATE_DIR: stateDirectory };
  const daemon = runHostDaemon(env, 20_000);
  try {
    const origin = await daemon.origin;
    const owner = await localOwnerFetch(stateDirectory, origin);

    // On-demand Runtime stays stopped at boot until a Bot/Routine request arrives.
    expect(runtimeChildPids(daemon.pid)).toEqual([]);
    expect((await owner(RUNTIME_READ, {})).status).toBe(200);
    await expect.poll(() => runtimeChildPids(daemon.pid).length, { timeout: 10_000 }).toBe(1);
    const [pid] = runtimeChildPids(daemon.pid);
    if (!pid || pid === daemon.pid) throw new Error("Runtime must run as a separate process.");

    process.kill(pid, "SIGSTOP");
    try {
      const response = await owner("/api/diagnostics");
      expect(response.status).toBe(200);
      expect(runSigoCapture(env, ["status", "--json"]).stdout).toContain(`"pid":${daemon.pid}`);
      const stoppedSignal = AbortSignal.timeout(300);
      const blockedStatus = await owner(RUNTIME_READ, {}, stoppedSignal).then(
        (res) => res.status,
        () => 0,
      );
      expect(blockedStatus).not.toBe(200);
      expect(stoppedSignal.aborted).toBe(true);
    } finally {
      process.kill(pid, "SIGKILL");
    }

    await expect.poll(() => runtimeChildPids(daemon.pid), { timeout: 10_000 }).toEqual([]);

    // Next Bot request restarts Runtime cleanly with a new PID while the Host daemon stays alive.
    expect((await owner(RUNTIME_READ, {})).status).toBe(200);
    await expect.poll(() => runtimeChildPids(daemon.pid).length, { timeout: 12_000 }).toBe(1);
    expect(runtimeChildPids(daemon.pid)[0]).not.toBe(pid);
    expect(runSigoCapture(env, ["status", "--json"]).stdout).toContain(`"pid":${daemon.pid}`);
  } finally {
    await daemon.stop();
    rmSync(home, { recursive: true, force: true });
  }
});

test("killing Runtime with SIGKILL during continuous terminal output loses zero bytes on local and Relay streams", async ({
  browser,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC and the isolated real herdr-core.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-runtime-sigkill-");
  const core = await startCore(join(root, "core"), "runtime-sigkill-probe");
  let linked: LinkedEnvironment | undefined;
  let relayChannel: RecordsChannel | undefined;
  let localChannel: RecordsChannel | undefined;
  try {
    const totalLines = 200;
    const spawned = await coreRpc(core.socketPath, "terminal.run", {
      argv: [
        "/bin/sh",
        "-c",
        `stty -echo 2>/dev/null || true; read _go; i=0; while [ "$i" -lt ${totalLines} ]; do printf 'SEQ:%04d:END\\n' "$i"; i=$((i + 1)); sleep 0.01; done; printf 'SEQ:DONE\\n'; sleep 60`,
      ],
      name: "continuous-output-probe",
    });
    const streamAddress = (spawned.result as { address?: string } | undefined)?.address;
    if (!streamAddress) throw new Error("Failed to spawn continuous output terminal.");

    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
      // Keep Runtime alive through the mid-stream SIGKILL under CI load; idle exit is asserted after restart.
      env: { SIGO_RUNTIME_IDLE_MS: "10000" },
    });
    const { hostDaemon, target } = linked;
    const origin = await hostDaemon.origin;
    const owner = await localOwnerFetch(join(root, "state"), origin);
    const directory = terminalDirectorySchema.parse(await (await owner("/api/terminals")).json());
    const coreId = directory.cores[0]?.coreId;
    if (!coreId) throw new Error("Missing isolated core.");
    const reference = { environmentId: target.environmentId, coreId, terminalId: streamAddress };

    const device = await createDevice();
    const session = await linked.trust(device, { name: "Continuous stream peer", kind: "browser" });
    const opened = await openDeviceRecords(target, device, session);
    expect(opened.status).toBe(200);
    relayChannel = opened.channel;
    if (!relayChannel) throw new Error("Missing Relay terminal channel.");
    localChannel = await openRecordsChannel(origin, owner.cookie);

    const liveRelay = relayChannel;
    const liveLocal = localChannel;
    liveRelay.send({
      kind: "mount",
      mountId: 1,
      clientInstance,
      visible: true,
      reference,
      grid: { cols: 80, rows: 24 },
    });
    liveLocal.send({
      kind: "mount",
      mountId: 1,
      clientInstance,
      visible: true,
      reference,
      grid: { cols: 80, rows: 24 },
    });
    await expect
      .poll(() => liveRelay.records.some((r) => r.kind === "mounted" && r.mountId === 1))
      .toBe(true);
    await expect
      .poll(() => liveLocal.records.some((r) => r.kind === "mounted" && r.mountId === 1))
      .toBe(true);

    const beforeProbe = await core.probe();

    // Wake on-demand Runtime before starting the continuous byte stream.
    expect(runtimeChildPids(hostDaemon.pid)).toEqual([]);
    expect((await owner(RUNTIME_READ, {})).status).toBe(200);
    await expect.poll(() => runtimeChildPids(hostDaemon.pid).length, { timeout: 10_000 }).toBe(1);
    const [runtimePid] = runtimeChildPids(hostDaemon.pid);
    if (!runtimePid || runtimePid === hostDaemon.pid) {
      throw new Error("Missing separate Runtime child PID.");
    }

    // Release the producer so continuous output flows over both local and Relay streams simultaneously.
    await coreRpc(core.socketPath, "terminal.send", {
      terminal: streamAddress,
      text: "go",
      force: true,
      wait: false,
    });

    // Wait until mid-stream output is actively flowing on both channels, then SIGKILL Runtime.
    await expect.poll(() => liveRelay.output(1).toString("utf8")).toContain("SEQ:0020:END");
    await expect.poll(() => liveLocal.output(1).toString("utf8")).toContain("SEQ:0020:END");
    process.kill(runtimePid, "SIGKILL");
    await expect.poll(() => runtimeChildPids(hostDaemon.pid), { timeout: 10_000 }).toEqual([]);

    // Both streams must finish receiving every single line with zero gaps and zero duplicates.
    await expect
      .poll(() => liveRelay.output(1).toString("utf8"), { timeout: 30_000 })
      .toContain("SEQ:DONE");
    await expect
      .poll(() => liveLocal.output(1).toString("utf8"), { timeout: 30_000 })
      .toContain("SEQ:DONE");

    const expectedSequence = Array.from({ length: totalLines }, (_, index) => index);
    expect(extractSequenceNumbers(liveLocal.output(1).toString("utf8"))).toEqual(expectedSequence);
    expect(extractSequenceNumbers(liveRelay.output(1).toString("utf8"))).toEqual(expectedSequence);

    // Subsequent Bot demand restarts Runtime cleanly with a new PID and then exits idle.
    expect((await owner(RUNTIME_READ, {})).status).toBe(200);
    await expect.poll(() => runtimeChildPids(hostDaemon.pid).length, { timeout: 10_000 }).toBe(1);
    expect(runtimeChildPids(hostDaemon.pid)[0]).not.toBe(runtimePid);
    await expect.poll(() => runtimeChildPids(hostDaemon.pid), { timeout: 30_000 }).toEqual([]);
    expect((await core.probe()).pid).toBe(beforeProbe.pid);
  } finally {
    relayChannel?.close();
    localChannel?.close();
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
        clientInstance,
        visible: true,
        grid: { cols: 80, rows: 24 },
        reference: { environmentId: target.environmentId, coreId, terminalId: "t7" },
      },
      { kind: "take", mountId: 1, rows: 24, cols: 80, takeId: 1 },
    );
    const control = await live.control(1, 1);
    expect(control).toMatchObject({ take: "taken", owner: "self" });

    const reference = { environmentId: target.environmentId, coreId, terminalId: "t7" };
    const archived = (await openDeviceRecords(target, device, session)).channel;
    if (!archived) throw new Error("Missing archival terminal stream.");
    archived.send({
      kind: "mount",
      mountId: 1,
      clientInstance,
      visible: true,
      grid: { cols: 80, rows: 24 },
      reference,
      resume: {},
    });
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
    // The revocation turned New-device approval on (SIGO-1265). This test is about cursors, so turn it off again.
    const relaxed = runSigoCapture(env, ["device", "approval", "off", "--yes", "--json"]);
    expect(relaxed.code, relaxed.output).toBe(0);
    const reenrolled = await linked.trust(device);
    const replacement = (await openDeviceRecords(target, device, reenrolled)).channel;
    if (!replacement) throw new Error("Missing terminal stream after device re-enrollment.");
    replacement.send({
      kind: "mount",
      mountId: 1,
      clientInstance,
      visible: true,
      grid: { cols: 80, rows: 24 },
      reference,
      resume: { cursor },
    });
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

test("full Host daemon restart preserves the trusted Relay terminal and original Core PTY", async ({
  browser,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires SIGO_TEST_HC and the isolated PTY probe.");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-relay-restart-");
  const core = await startCore(join(root, "core"), "relay-restart-probe");
  let linked: LinkedEnvironment | undefined;
  let remote: RecordsChannel | undefined;
  let resumed: RecordsChannel | undefined;
  try {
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
    const reference = { environmentId: target.environmentId, coreId, terminalId: "t7" };

    const device = await createDevice();
    const session = await linked.trust(device);
    remote = (await openDeviceRecords(target, device, session)).channel;
    if (!remote) throw new Error("Missing Relay terminal channel.");
    const initial = remote;
    initial.send({
      kind: "mount",
      mountId: 1,
      clientInstance,
      visible: true,
      grid: { cols: 80, rows: 24 },
      reference,
      resume: {},
    });
    await expect.poll(() => initial.output(1).toString()).toContain("KEYS[]");
    const started = initial.records.find((record) => record.kind === "resume_started");
    if (!started) throw new Error("Missing Relay terminal cursor.");

    const beforeDaemonPid = hostDaemon.pid;
    const corePid = (await core.probe()).pid;
    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "f",
      force: true,
      wait: false,
    });
    await expect.poll(() => initial.output(1).toString()).toContain("KEYS[660d]");
    const cursor = { id: started.id, offset: initial.output(1).length };

    await linked.restartHostDaemon();
    expect(linked.hostDaemon.pid).not.toBe(beforeDaemonPid);

    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "s",
      force: true,
      wait: false,
    });

    // Persisted trusted device reopens a Relay stream and recovers via fresh snapshot after daemon restart.
    resumed = (await openDeviceRecords(target, device, null)).channel;
    if (!resumed) throw new Error("Could not resume using the persisted trusted device.");
    const after = resumed;
    after.send({
      kind: "mount",
      mountId: 1,
      clientInstance,
      visible: true,
      grid: { cols: 80, rows: 24 },
      reference,
      resume: { cursor },
    });
    await expect.poll(() => after.output(1).toString()).toContain("KEYS[660d730d]");
    const resumedStart = after.records.find((record) => record.kind === "resume_started");
    expect(resumedStart).toMatchObject({ snapshot: true, offset: 0 });
    expect(resumedStart?.id).not.toBe(cursor.id);

    after.send({ kind: "take", mountId: 1, rows: 24, cols: 80, takeId: 1 });
    const control = await after.control(1, 1);
    expect(control).toMatchObject({ take: "taken", owner: "self" });
    after.send({
      kind: "input",
      mountId: 1,
      epoch: control.epoch,
      seq: 1,
      data: Buffer.from("ab"),
    });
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
