// SIGO-263 Mobile unified environment projection stream, four-scope fault isolation and recovery, and device-revocation stream termination E2E acceptance:
// 1. Trusted mobile device subscribes to `POST /api/environment/stream` over a real Relay E2E-encrypted tunnel:
//    verifies initial snapshot, live incremental deltas, zero steady-state `/api/terminals` polling, and background/foreground pause and resync to fresh snapshot;
// 2. Injects environment transport interruption (Companion restart), machine target disconnect/identity mismatch, and single-pane stream drop:
//    verifies four-scope states and blast radii match strictly, and after recovery waits for fresh snapshot, takes control implicitly, and delivers real probe input (same PID, no replay);
// 3. Revokes device authorization on the computer (`sigo devices revoke`):
//    verifies `/api/environment/stream` disconnects immediately, connect probe returns `device_revoked`, and subsequent protected directory reads are rejected.
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import {
  applyEnvironmentStreamEvent,
  ENVIRONMENT_STREAM_PATH,
  normalizeMachineTargetState,
  readEnvironmentStreamEvents,
  type EnvironmentProjectionState,
  type MachineTargetStatus,
} from "../../contexts/environment/src/contract.ts";
import { type ControlRecord } from "../../contexts/terminals/src/contract.ts";
import { runDevices } from "./companion-fixture.ts";
import { cleanUp, coreRpc, startCore } from "./core-fixture.ts";
import {
  createDevice,
  environmentFetch,
  environmentRequest,
  proveDevice,
  proveGrant,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { openDeviceRecords, type RecordsChannel } from "./records-channel.ts";

const hex = (text: string) => Buffer.from(text).toString("hex");

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

async function* decodeBody(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        const tail = decoder.decode();
        if (tail) yield tail;
        return;
      }
      yield decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

interface RelayProjectionClient {
  readonly paths: string[];
  /**
   * The AccessSession this simulated device currently holds. `/api/connect` rotates it (the Companion drops the
   * presented session, `apps/companion/src/device-api.ts` connect handler), so every later request from the same
   * device must read it here instead of keeping the session it started with.
   */
  session(): string | null;
  readonly getState: () => {
    phase: "loading" | "ready" | "refused";
    transport: "connected" | "reconnecting" | "unauthorized";
    refusal: string | undefined;
    projection: EnvironmentProjectionState | undefined;
    recoveries: number;
  };
  start(): void;
  suspend(): void;
  dispose(): void;
}

interface RelayProjectionOptions {
  /**
   * Test seam: awaited before each post-stream revocation probe (`/api/connect`). Holding it until the Companion is
   * back makes the probe reach a live Companion, so the reconnect deterministically rotates the session.
   */
  beforeProbe?: () => Promise<void>;
}

/** Simulate mobile client consuming `/api/environment/stream` over Relay E2E tunnel (matching mobile store protocol). */
function startMobileRelayProjection(
  linked: LinkedEnvironment,
  device: TestDevice,
  initialSession: string,
  options: RelayProjectionOptions = {},
): RelayProjectionClient {
  const { target } = linked;
  let session: string | null = initialSession;
  const paths: string[] = [];
  let controller: AbortController | undefined;
  let state: {
    phase: "loading" | "ready" | "refused";
    transport: "connected" | "reconnecting" | "unauthorized";
    refusal: string | undefined;
    projection: EnvironmentProjectionState | undefined;
    recoveries: number;
  } = {
    phase: "loading",
    transport: "reconnecting",
    refusal: undefined,
    projection: undefined,
    recoveries: 0,
  };

  async function postWithProof(
    path: string,
    purpose: string,
    body: object,
    signal: AbortSignal,
  ): Promise<Response> {
    const proof = await proveDevice(target, device, purpose, session);
    paths.push(path);
    const { response, session: nextSession } = await environmentFetch(
      target,
      path,
      JSON.stringify({ ...body, ...proof }),
      session,
      signal,
    );
    if (nextSession !== undefined) session = nextSession;
    return response;
  }

  async function probeRevocation(): Promise<string | undefined> {
    await options.beforeProbe?.();
    try {
      const proof = await proveDevice(target, device, "connect", session);
      const reply = await environmentRequest(target, "/api/connect", proof, session);
      if (reply.status === 200) {
        if (reply.session !== undefined) session = reply.session;
        return undefined;
      }
      const err = (reply.body as { error?: string } | undefined)?.error;
      if (err === "untrusted_device") {
        // Matches mobile joinEnvironment: when a revoked device attempts to exchange a grant, the environment returns 403 device_revoked.
        const grantRes = await linked.site.service.fetch(
          `/v1/account/environments/${target.environmentId}/grant`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${linked.owner.sessionToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ key: device.key }),
          },
        );
        if (grantRes.status === 200) {
          const { grant } = (await grantRes.json()) as { grant: string };
          const grantProof = await proveGrant(target, device);
          const grantReply = await environmentRequest(target, "/api/grant", {
            ...grantProof,
            grant,
          });
          const grantErr = (grantReply.body as { error?: string } | undefined)?.error;
          if (grantErr) return grantErr;
        }
        return err;
      }
      if (err === "device_revoked") return "device_revoked";
      if (reply.status === 401 || reply.status === 403) return err ?? "grant_rejected";
      return undefined;
    } catch {
      return undefined;
    }
  }

  function markRefused(refusal: string): void {
    state = {
      phase: "refused",
      transport: "unauthorized",
      refusal,
      projection: undefined,
      recoveries: state.recoveries,
    };
  }

  function markReconnecting(): void {
    state = {
      phase: state.phase,
      transport: "reconnecting",
      refusal: state.refusal,
      projection: state.projection,
      recoveries: state.recoveries,
    };
  }

  async function loop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let resync = false;
      try {
        const response = await postWithProof(ENVIRONMENT_STREAM_PATH, "directory", {}, signal);
        if (response.status === 401 || response.status === 403) {
          markRefused("device_revoked");
          return;
        }
        if (response.status !== 200 || !response.body) {
          throw new Error(`stream status ${response.status}`);
        }
        for await (const event of readEnvironmentStreamEvents(decodeBody(response.body))) {
          if (signal.aborted) return;
          const applied = applyEnvironmentStreamEvent(state.projection, event);
          if (applied.resyncRequired) {
            resync = true;
            break;
          }
          if (!applied.state) continue;
          const recovered =
            state.projection !== undefined &&
            (state.transport !== "connected" || state.projection.localCore.state !== "connected") &&
            applied.state.localCore.state === "connected";
          state = {
            phase: "ready",
            transport: "connected",
            refusal: undefined,
            projection: applied.state,
            recoveries: recovered ? state.recoveries + 1 : state.recoveries,
          };
        }
        if (signal.aborted) return;
        if (resync) continue;

        const refusal = await probeRevocation();
        if (signal.aborted) return;
        if (refusal) {
          markRefused(refusal);
          return;
        }
        markReconnecting();
      } catch {
        if (signal.aborted) return;
        const refusal = await probeRevocation();
        if (signal.aborted) return;
        if (refusal) {
          markRefused(refusal);
          return;
        }
        markReconnecting();
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  return {
    paths,
    session: () => session,
    getState: () => state,
    start() {
      if (controller || state.phase === "refused") return;
      controller = new AbortController();
      void loop(controller.signal);
    },
    suspend() {
      controller?.abort();
      controller = undefined;
    },
    dispose() {
      controller?.abort();
      controller = undefined;
    },
  };
}

function findMachine(
  projection: EnvironmentProjectionState | undefined,
  coreId: string,
): MachineTargetStatus | undefined {
  if (!projection) return undefined;
  const found = projection.machines.find((m) => m.id === coreId);
  if (found) return found;
  const core = projection.directory.cores.find((c) => c.coreId === coreId);
  if (!core?.machine) return undefined;
  return {
    id: core.machine.id,
    name: core.machine.name,
    sourceCoreId: coreId,
    state: normalizeMachineTargetState(core.machine.state),
    freshness: core.freshness ?? "fresh",
    since: core.machine.since,
    why: core.machine.why,
    host: core.machine.host,
    version: core.machine.version,
  };
}

/** Attach terminal over Relay data channel (ADR-0028): keeps channel open until caller invokes abort(). */
interface RelayTerminal {
  channel: RecordsChannel;
  mountId: number;
  control: ControlRecord;
  firstFrame: string;
  abort: () => void;
}

/** Open Relay data channel, mount terminal, and wait for first control status and initial screen frame. */
async function openRelayTerminalToFirstFrame(
  target: EnvironmentTarget,
  device: TestDevice,
  session: string | null,
  reference: { environmentId: string; coreId: string; address: string },
): Promise<RelayTerminal> {
  const { status, channel } = await openDeviceRecords(target, device, session);
  expect(status).toBe(200);
  const records = channel!;
  const mountId = 1;
  records.send({ kind: "mount", mountId, visible: true, reference });
  const latestControl = () =>
    records.records.findLast(
      (record): record is ControlRecord => record.kind === "control" && record.mountId === mountId,
    );
  await expect
    .poll(() => Boolean(latestControl()) && records.output(mountId).length > 0, {
      timeout: 15_000,
    })
    .toBe(true);
  return {
    channel: records,
    mountId,
    control: latestControl()!,
    firstFrame: records.output(mountId).toString("utf8"),
    abort: () => records.close(),
  };
}

/** Take control on this data channel at 80x24, wait for acknowledgment, then send input with the new epoch. */
async function takeAndSendThroughRelay(terminal: RelayTerminal, text: string): Promise<void> {
  const { channel, mountId } = terminal;
  channel.send({ kind: "take", mountId, takeId: 1, cols: 80, rows: 24 });
  const control = await channel.control(mountId, 1);
  expect(control).toMatchObject({ take: "taken", owner: "self" });
  channel.send({ kind: "input", mountId, epoch: control.epoch, seq: 1, data: Buffer.from(text) });
}

test("中继受信手机会话：快照与增量、前后台重连、环境传输中断、单窗格断流恢复与探针输入、设备撤销停流", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-mobile-env-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  let client: RelayProjectionClient | undefined;

  try {
    core = await startCore(join(root, "core"), "mobile-probe", join(root, "core.sock"));
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const device = await createDevice();
    const session = await linked.trust(device, { name: "Mobile SIGO-263", kind: "phone" });

    client = startMobileRelayProjection(linked, device, session);
    client.start();

    // 1. Initial snapshot lands with zero steady-state /api/terminals polling.
    await expect.poll(() => client?.getState().phase, { timeout: 15_000 }).toBe("ready");
    expect(client.getState().transport).toBe("connected");
    expect(client.getState().projection?.localCore.state).toBe("connected");
    const localCore = client.getState().projection?.directory.cores.find((c) => !c.machine);
    expect(localCore).toBeDefined();
    const probeTerminal = localCore?.terminals.find((t) => t.name === "mobile-probe");
    expect(probeTerminal).toBeDefined();
    const probeAddress = probeTerminal!.address;
    expect(client.paths.filter((p) => p === "/api/terminals")).toHaveLength(0);

    // 2. Live incremental delta: creating a terminal in the isolated core updates the projection stream automatically.
    const added = await coreRpc(core.socketPath, "terminal.run", {
      argv: ["/bin/sh", "-c", "sleep 60"],
      name: "mobile-delta-term",
    });
    const addedAddress = (added.result as { address?: string } | undefined)?.address;
    expect(addedAddress).toBeTruthy();

    await expect
      .poll(
        () =>
          client
            ?.getState()
            .projection?.directory.cores.find((c) => !c.machine)
            ?.terminals.some((t) => t.address === addedAddress) ?? false,
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(client.paths.filter((p) => p === "/api/terminals")).toHaveLength(0);

    // 3. Background/foreground transition: suspending stops the stream while keeping snapshot; resuming reconciles newly added background terminals.
    client.suspend();
    expect(client.getState().phase).toBe("ready");
    const afterBg = await coreRpc(core.socketPath, "terminal.run", {
      argv: ["/bin/sh", "-c", "sleep 60"],
      name: "mobile-bg-term",
    });
    const bgAddress = (afterBg.result as { address?: string } | undefined)?.address;
    expect(bgAddress).toBeTruthy();

    client.start();
    await expect
      .poll(
        () =>
          client
            ?.getState()
            .projection?.directory.cores.find((c) => !c.machine)
            ?.terminals.some((t) => t.address === bgAddress) ?? false,
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(client.getState().transport).toBe("connected");

    // 4. Inject environment transport interruption (Companion restart): retains directory and reconnects automatically.
    const recoveriesBefore = client.getState().recoveries;
    await linked.restartCompanion();
    await expect
      .poll(() => client?.getState().recoveries ?? 0, { timeout: 20_000 })
      .toBeGreaterThan(recoveriesBefore);
    expect(client.getState().transport).toBe("connected");
    expect(client.getState().projection?.localCore.state).toBe("connected");

    // 5. Inject single-pane stream drop: environment and local core remain healthy; after reconnect, wait for new-epoch first frame, take control implicitly, and deliver probe input.
    const reference = {
      environmentId: linked.target.environmentId,
      coreId: localCore!.coreId,
      address: probeAddress,
    };
    const probeBefore = await core.probe();
    // The reconnect after the restart may have rotated the session (SIGO-347): open channels on the current one.
    const firstObs = await openRelayTerminalToFirstFrame(
      linked.target,
      device,
      client.session(),
      reference,
    );
    await takeAndSendThroughRelay(firstObs, "FIRST\r");
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toContain(hex("FIRST\r"));

    // Simulate single-pane stream drop: environment stream and local core stay connected.
    firstObs.abort();
    expect(client.getState().transport).toBe("connected");
    expect(client.getState().projection?.localCore.state).toBe("connected");

    // Single-pane recovery: reconnect with a new streamId, wait for first frame, take control again, and deliver input (same PID, no replay).
    const secondObs = await openRelayTerminalToFirstFrame(
      linked.target,
      device,
      client.session(),
      reference,
    );
    await takeAndSendThroughRelay(secondObs, "RECOVERED\r");
    await expect
      .poll(async () => (await core!.probe()).keys, { timeout: 10_000 })
      .toContain(hex("RECOVERED\r"));

    const probeAfter = await core.probe();
    expect(probeAfter.pid).toBe(probeBefore.pid);
    expect(countOccurrences(probeAfter.keys, hex("FIRST\r"))).toBe(1);
    expect(countOccurrences(probeAfter.keys, hex("RECOVERED\r"))).toBe(1);
    secondObs.abort();

    // 6. Revoke device authorization: server drops stream, client stops subscribing and clears protected directory, subsequent reads return 401/403.
    const listed = runDevices(linked.env);
    expect(listed.code, listed.output).toBe(0);
    const match = /^\s*([0-9a-f]{12})\s+Mobile SIGO-263\b/m.exec(listed.output);
    expect(match?.[1], listed.output).toBeTruthy();
    const revoked = runDevices(linked.env, "revoke", match![1]!);
    expect(revoked.code, revoked.output).toBe(0);

    await expect.poll(() => client?.getState().phase, { timeout: 15_000 }).toBe("refused");
    expect(client.getState().refusal).toBe("device_revoked");
    expect(client.getState().transport).toBe("unauthorized");
    expect(client.getState().projection).toBeUndefined();

    // Verify no reconnect attempts happen after revocation and protected directory remains inaccessible.
    const callsAfterRevoke = client.paths.filter((p) => p === ENVIRONMENT_STREAM_PATH).length;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect(client.paths.filter((p) => p === ENVIRONMENT_STREAM_PATH).length).toBe(callsAfterRevoke);

    // Probe with the session the device held when it was revoked: the start session may already be rotated away,
    // which would make these 401s pass without proving the revocation.
    const revokedSession = client.session();
    const deniedChallenge = await environmentRequest(
      linked.target,
      "/api/challenge",
      { purpose: "directory" },
      revokedSession,
    );
    expect(deniedChallenge.status).toBe(401);

    const deniedStream = await environmentRequest(
      linked.target,
      ENVIRONMENT_STREAM_PATH,
      {},
      revokedSession,
    );
    expect(deniedStream.status).toBe(401);

    const deniedList = await environmentRequest(
      linked.target,
      "/api/terminals",
      {},
      revokedSession,
    );
    expect(deniedList.status).toBe(401);
  } finally {
    await cleanUp(
      () => client?.dispose(),
      () => linked?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

// SIGO-347: when the stream ends on a Companion restart, the device's revocation probe calls `/api/connect`. If the
// Companion is already back, connect issues a new session and drops the presented one, so a channel opened with the
// session the device started with gets 401 `session_required`. Holding the probe until the restart completes pins that
// ordering instead of leaving it to scheduling.
test("Companion restart: the reconnect probe rotates the AccessSession, and terminal channels follow the current one", async ({
  browser,
}) => {
  test.setTimeout(60_000);
  const root = mkdtempSync("/tmp/sigo-mobile-rotate-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  let client: RelayProjectionClient | undefined;
  let releaseProbe = () => {};

  try {
    core = await startCore(join(root, "core"), "rotate-probe", join(root, "core.sock"));
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const device = await createDevice();
    const session = await linked.trust(device, { name: "Mobile SIGO-347", kind: "phone" });
    const probeHeld = new Promise<void>((resolve) => (releaseProbe = resolve));
    client = startMobileRelayProjection(linked, device, session, { beforeProbe: () => probeHeld });
    client.start();
    await expect.poll(() => client?.getState().phase, { timeout: 15_000 }).toBe("ready");
    const localCore = client.getState().projection?.directory.cores.find((c) => !c.machine);
    const probeTerminal = localCore?.terminals.find((t) => t.name === "rotate-probe");
    expect(probeTerminal).toBeDefined();

    const recoveriesBefore = client.getState().recoveries;
    await linked.restartCompanion();
    releaseProbe();
    await expect
      .poll(() => client?.getState().recoveries ?? 0, { timeout: 20_000 })
      .toBeGreaterThan(recoveriesBefore);

    // The probe reached the restarted Companion: the device now holds a new session and the old one is gone.
    const current = client.session();
    expect(current).not.toBe(session);
    const stale = await environmentRequest(
      linked.target,
      "/api/challenge",
      { purpose: "observe" },
      session,
    );
    expect(stale).toMatchObject({ status: 401, body: { error: "session_required" } });

    const observed = await openRelayTerminalToFirstFrame(linked.target, device, current, {
      environmentId: linked.target.environmentId,
      coreId: localCore!.coreId,
      address: probeTerminal!.address,
    });
    expect(observed.firstFrame.length).toBeGreaterThan(0);
    observed.abort();
  } finally {
    releaseProbe();
    await cleanUp(
      () => client?.dispose(),
      () => linked?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("中继受信手机会话：机器目标掉线与身份失配只隔离该目标，本机与另一在线机器继续工作", async ({
  browser,
}) => {
  test.skip(Boolean(process.env.SIGO_TEST_HC), "机器目标只在协议夹具里预置。");
  test.setTimeout(90_000);
  const root = mkdtempSync("/tmp/sigo-mobile-machine-");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  let client: RelayProjectionClient | undefined;

  try {
    core = await startCore(join(root, "core"), "host-probe", join(root, "core.sock"), {
      machines: [
        {
          name: "alpha",
          id: "machine-a",
          terminals: [{ address: "t1", name: "alpha-shell", cwd: "/srv/alpha" }],
        },
        {
          name: "beta",
          id: "machine-b",
          terminals: [{ address: "t1", name: "beta-shell", cwd: "/srv/beta" }],
        },
      ],
    });
    linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
    const device = await createDevice();
    const session = await linked.trust(device, { name: "Mobile Machine", kind: "phone" });

    client = startMobileRelayProjection(linked, device, session);
    client.start();

    await expect
      .poll(() => client?.getState().projection?.machines.length ?? 0, { timeout: 15_000 })
      .toBe(2);

    // Disconnect machine target alpha (third argument is since_ms timestamp).
    core.setMachineState?.("alpha", "unreachable", Date.now() - 120_000);
    await expect
      .poll(() => findMachine(client?.getState().projection, "machine-a")?.state, {
        timeout: 10_000,
      })
      .toBe("unreachable");

    // Local core and beta stay connected, unaffected by alpha.
    expect(client.getState().transport).toBe("connected");
    expect(client.getState().projection?.localCore.state).toBe("connected");
    expect(findMachine(client.getState().projection, "machine-b")?.state).toBe("connected");

    // While alpha is unreachable, beta terminal continues observing, taking control, and delivering probe input via Relay.
    const betaObs = await openRelayTerminalToFirstFrame(linked.target, device, client.session(), {
      environmentId: linked.target.environmentId,
      coreId: "machine-b",
      address: "t1",
    });
    await takeAndSendThroughRelay(betaObs, "BETA_OK\r");
    await expect
      .poll(() => core?.targetProbe?.("beta/t1")?.keys ?? "", { timeout: 10_000 })
      .toContain(hex("BETA_OK\r"));
    betaObs.abort();

    // Recover alpha: projection transitions back to connected; alpha terminal becomes ready and delivers probe input.
    core.setMachineState?.("alpha", "connected", null);
    await expect
      .poll(() => findMachine(client?.getState().projection, "machine-a")?.state, {
        timeout: 10_000,
      })
      .toBe("connected");

    const alphaObs = await openRelayTerminalToFirstFrame(linked.target, device, client.session(), {
      environmentId: linked.target.environmentId,
      coreId: "machine-a",
      address: "t1",
    });
    await takeAndSendThroughRelay(alphaObs, "ALPHA_BACK\r");
    await expect
      .poll(() => core?.targetProbe?.("alpha/t1")?.keys ?? "", { timeout: 10_000 })
      .toContain(hex("ALPHA_BACK\r"));
    alphaObs.abort();

    // Inject permanent identity change on alpha: detected as identity_mismatch while local core and beta stay unaffected.
    core.setMachineIdentity?.("alpha", "machine-a-impostor");
    await expect
      .poll(() => findMachine(client?.getState().projection, "machine-a")?.state, {
        timeout: 10_000,
      })
      .toBe("identity_mismatch");
    expect(findMachine(client.getState().projection, "machine-b")?.state).toBe("connected");
    expect(client.getState().projection?.localCore.state).toBe("connected");
  } finally {
    await cleanUp(
      () => client?.dispose(),
      () => linked?.dispose(),
      () => core?.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
