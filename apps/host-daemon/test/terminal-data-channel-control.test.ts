import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { proofMessage, type DeviceProof, type ProofPurpose } from "@sigo/access/contract";
import { Access, SESSION_LIFETIME_SECONDS } from "@sigo/access/server";
import { CoreSessions, type CoreSession } from "@sigo/environment/server";
import {
  decodeDownstreamRecord,
  encodeTerminalRecords,
  TerminalRecordReader,
  type DownstreamRecord,
  type UpstreamRecord,
} from "@sigo/terminals/contract";
import { TerminalControl } from "@sigo/terminals/server";
import { afterEach, expect, test, vi } from "vitest";

import { deviceAccess } from "../src/device-api.ts";
import { TerminalDataChannels } from "../src/terminal-data-channel.ts";
import type { OpenImageLanding } from "../src/terminal-data-images.ts";
import type { WorkbenchAccess } from "../src/workbench.ts";

// Transport-agnostic layer of Terminal data channels (SIGO-284, ADR-0028): one channel hosts multiple terminals, authorizes via Access, and closes immediately on revocation.
// Core uses a protocol stub (byte-for-byte controllable terminal bytes); Trusted devices use real Access (temp state directory, real signed tickets and proofs).
// Real core and WebSocket transport tests live in tooling/tests/terminal-data-channel.spec.ts.

const ENVIRONMENT = "env-1";
const reference = (address: string) => ({ environmentId: ENVIRONMENT, coreId: "core-1", address });

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function unused(): never {
  throw new Error("这个测试用不到。");
}

/** Core stub: two running terminals t1 and t2, each emitting size first then bytes from `outputs`; records written commands after takeover. */
const DIAGNOSTIC_WRITE_TIME = 1770000000000.5;

function fakeCore(
  outputs: Record<string, Uint8Array[]>,
  openImageLanding?: OpenImageLanding,
  /** When given, observe streams for these terminals end after sending bytes, and `terminal.get` returns this state (stream dropped while live vs terminal exited). */
  streamEnds?: Record<string, "live" | "finished">,
  /** When given, awaited between chunks (simulating incremental reads from the core socket, one event-loop turn per chunk). */
  between?: () => Promise<void>,
  /** When true, input bytes written after takeover are echoed back verbatim as that terminal's output. */
  echoes = false,
) {
  /** Open core channels per address: echoes reach every channel of the terminal, like core's fan-out. */
  const listeners = new Map<string, Set<{ queue: Uint8Array[]; wake?: () => void }>>();
  const echo = (address: string, data: Uint8Array) => {
    for (const listener of listeners.get(address) ?? []) listener.queue.push(data);
    // Echo returns two event-loop turns later (real core goes through PTY and program), not in the same batch as this input's receipt.
    setImmediate(() =>
      setImmediate(() => {
        for (const listener of listeners.get(address) ?? []) listener.wake?.();
      }),
    );
  };
  async function* live(address: string, signal: AbortSignal) {
    const listener: { queue: Uint8Array[]; wake?: () => void } = { queue: [] };
    const set = listeners.get(address) ?? new Set();
    listeners.set(address, set);
    set.add(listener);
    const aborted = new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    try {
      while (!signal.aborted) {
        for (const data of listener.queue.splice(0)) yield { kind: "data" as const, data };
        await Promise.race([aborted, new Promise<void>((resolve) => (listener.wake = resolve))]);
      }
    } finally {
      set.delete(listener);
    }
  }
  /** Hold core's openActive per address (simulating 230-280 ms takeover on real core); `release` unblocks it. */
  const held = new Map<string, Promise<void>>();
  const releases = new Map<string, () => void>();
  const written: { address: string; command: string }[] = [];
  const released: string[] = [];
  /** History line count requested per observe call (undefined if not requested). */
  const history: { address: string; lines: number | undefined }[] = [];
  const core: CoreSession = {
    coreId: "core-1",
    name: "core",
    directory: {
      terminals: Object.keys(outputs).map((address) => ({ address, state: "live" })),
    },
    async *observe(address, signal, onRoute, options) {
      history.push({ address, lines: options?.history });
      try {
        onRoute?.({ socket: "/core.sock", coreId: "core-1", address, pid: 41, createdMs: 7 });
        yield { kind: "resize", cols: 80, rows: 24 };
        for (const data of outputs[address] ?? []) {
          yield { kind: "data", data };
          await between?.();
        }
        if (streamEnds?.[address]) return;
        yield* live(address, signal);
      } finally {
        released.push(address);
      }
    },
    async openActive(address, grid, signal) {
      await held.get(address);
      written.push({ address, command: `resize ${grid.cols}x${grid.rows}` });
      return {
        send(command) {
          if (echoes && command.kind === "data") echo(address, command.data);
          written.push({
            address,
            command:
              command.kind === "data" || command.kind === "automatic"
                ? `${command.kind} ${Buffer.from(command.data).toString("hex")}`
                : command.kind === "facts"
                  ? `facts ${command.cell.join("x")}`
                  : `resize ${command.cols}x${command.rows}`,
          });
          if (command.kind === "data") command.onWritten?.(DIAGNOSTIC_WRITE_TIME);
          return true;
        },
        events: live(address, signal),
      };
    },
    readDirectory: unused,
    documents: unused,
    terminal: streamEnds
      ? async (address) => ({ address, state: streamEnds[address] ?? "finished" })
      : unused,
    exec: unused,
    run: unused,
    kill: unused,
    label: unused,
    screen: unused,
    input: unused,
  };
  class OneCore extends CoreSessions {
    override async find(coreId: string) {
      return coreId === core.coreId ? core : undefined;
    }
  }
  const coreSessions = new OneCore([]);
  const terminalControl = new TerminalControl(coreSessions, ENVIRONMENT);
  return {
    written,
    released,
    history,
    echo,
    hold(address: string) {
      held.set(address, new Promise((resolve) => releases.set(address, resolve)));
    },
    release: (address: string) => releases.get(address)?.(),
    channels: new TerminalDataChannels({
      terminalControl,
      ...(openImageLanding && { openImageLanding }),
    }),
  };
}

/** Local owner access (`owner:<session>`); `end()` simulates session expiry. */
function ownerAccess(): WorkbenchAccess & { end(): void } {
  const lifetime = new AbortController();
  return {
    controlScopeId: "owner:session-1",
    holder: () => ({ kind: "computer" }),
    active: () => !lifetime.signal.aborted,
    mayControl: () => !lifetime.signal.aborted,
    authorize: () => undefined,
    watch(controller) {
      const abort = () => controller.abort();
      lifetime.signal.addEventListener("abort", abort, { once: true });
      return () => lifetime.signal.removeEventListener("abort", abort);
    },
    end: () => lifetime.abort(),
  };
}

/** Channel peer: collects downstream records and records the close reason. */
function peer() {
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const records: DownstreamRecord[] = [];
  const ended: string[] = [];
  let resolveClosed: (reason: string) => void = () => undefined;
  const closed = new Promise<string>((resolve) => (resolveClosed = resolve));
  return {
    records,
    ended,
    /** Resolves with the close reason when the channel closes; waits on the event without advancing a (possibly fake) clock. */
    closed,
    transport: {
      send(bytes: Uint8Array) {
        records.push(...reader.push(bytes));
        return 0;
      },
      drained: () => Promise.resolve(),
      close(reason: string) {
        ended.push(reason);
        resolveClosed(reason);
      },
    },
    /** Terminal bytes received by a mount (concatenated, hex). */
    output(mountId: number) {
      return Buffer.concat(
        records.flatMap((record) =>
          record.kind === "output" && record.mountId === mountId ? [record.data] : [],
        ),
      ).toString("hex");
    },
  };
}

const send = (channel: { receive(bytes: Uint8Array): void }, ...records: UpstreamRecord[]) =>
  channel.receive(encodeTerminalRecords(records));

const KITTY_OK = new TextEncoder().encode("\x1b_Gi=31;OK\x1b\\");
const kittyHex = Buffer.from(KITTY_OK).toString("hex");

/** Latest control record answering `takeId` for one mount. */
function takeReply(records: DownstreamRecord[], takeId: number) {
  const record = records.findLast((item) => item.kind === "control" && item.takeId === takeId);
  if (record?.kind !== "control") throw new Error(`No reply for take ${takeId}.`);
  return record;
}

test("query replies (SIGO-353): observers are rejected and write nothing; the holder's reply goes to core as automatic input; cell pixels reach core as FACTS on take and on change", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
    { kind: "cell", mountId: 1, width: 18, height: 36 },
  );
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  const observing = client.records.find((record) => record.kind === "control");
  if (observing?.kind !== "control") throw new Error("No control record.");
  // Observer: no lease, so the reply is refused and core sees no write (cell pixels wait for a lease).
  send(channel, { kind: "reply", mountId: 1, epoch: observing.epoch, seq: 1, data: KITTY_OK });
  await expect
    .poll(() => client.records.filter((record) => record.kind === "input_receipt"))
    .toEqual([
      { kind: "input_receipt", mountId: 1, seq: 1, result: "rejected", reason: "not_held" },
    ]);
  expect(written).toEqual([]);

  send(channel, { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
  await expect.poll(() => takeReply(client.records, 1).take).toBe("taken");
  const { epoch } = takeReply(client.records, 1);
  send(
    channel,
    { kind: "reply", mountId: 1, epoch, seq: 2, data: KITTY_OK },
    { kind: "cell", mountId: 1, width: 20, height: 40 },
  );
  await expect
    .poll(() => written.map(({ command }) => command))
    .toEqual(["resize 80x24", "facts 18x36", `automatic ${kittyHex}`, "facts 20x40"]);
  expect(client.records.findLast((record) => record.kind === "input_receipt")).toEqual({
    kind: "input_receipt",
    mountId: 1,
    seq: 2,
    result: "accepted",
  });
});

test("query replies (SIGO-353): a background presize lease reports cell pixels but never answers; a late reply for an ended mount gets one receipt", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: false, reference: reference("t1") },
    { kind: "cell", mountId: 1, width: 18, height: 36 },
  );
  await expect.poll(() => client.records.some((record) => record.kind === "control")).toBe(true);
  send(channel, { kind: "take", mountId: 1, takeId: 1, cols: 100, rows: 30 });
  await expect.poll(() => takeReply(client.records, 1).take).toBe("taken");
  const { epoch } = takeReply(client.records, 1);
  send(channel, { kind: "reply", mountId: 1, epoch, seq: 1, data: KITTY_OK });
  await expect
    .poll(() => client.records.filter((record) => record.kind === "input_receipt"))
    .toEqual([
      { kind: "input_receipt", mountId: 1, seq: 1, result: "rejected", reason: "not_held" },
    ]);
  expect(written.map(({ command }) => command)).toEqual(["resize 100x30", "facts 18x36"]);

  send(
    channel,
    { kind: "reply", mountId: 9, epoch: 1, seq: 2, data: KITTY_OK },
    { kind: "cell", mountId: 9, width: 18, height: 36 },
  );
  await expect
    .poll(() => client.records.findLast((record) => record.kind === "input_receipt"))
    .toEqual({
      kind: "input_receipt",
      mountId: 9,
      seq: 2,
      result: "rejected",
      reason: "unmounted",
    });
  // The late cell size is ignored silently: one unmounted answer (for the reply), no protocol error.
  expect(
    client.records.filter((record) => record.kind === "unmounted" && record.mountId === 9),
  ).toHaveLength(1);
  expect(client.ended).toEqual([]);
});

test("query replies across a takeover handoff (SIGO-353): the previous holder's in-flight reply is rejected and never written; the new holder's reply is written exactly once", async () => {
  const { channels, written } = fakeCore({ t1: [] });
  const first = peer();
  const firstChannel = channels.open(ownerAccess(), first.transport);
  send(firstChannel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => first.records.some((record) => record.kind === "control")).toBe(true);
  send(firstChannel, { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
  await expect.poll(() => takeReply(first.records, 1).take).toBe("taken");
  const firstEpoch = takeReply(first.records, 1).epoch;
  send(firstChannel, { kind: "reply", mountId: 1, epoch: firstEpoch, seq: 1, data: KITTY_OK });
  await expect
    .poll(() => written.filter(({ command }) => command.startsWith("automatic")))
    .toHaveLength(1);

  const second = peer();
  const secondChannel = channels.open(
    { ...ownerAccess(), controlScopeId: "owner:session-2" },
    second.transport,
  );
  send(secondChannel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => second.records.some((record) => record.kind === "control")).toBe(true);
  send(secondChannel, { kind: "take", mountId: 1, takeId: 1, cols: 70, rows: 20 });
  await expect.poll(() => takeReply(second.records, 1).take).toBe("taken");
  const secondEpoch = takeReply(second.records, 1).epoch;

  // The first client answered a query it saw before learning of the handoff: its epoch is stale now.
  send(firstChannel, { kind: "reply", mountId: 1, epoch: firstEpoch, seq: 2, data: KITTY_OK });
  send(secondChannel, { kind: "reply", mountId: 1, epoch: secondEpoch, seq: 1, data: KITTY_OK });
  await expect
    .poll(() => first.records.findLast((record) => record.kind === "input_receipt"))
    .toMatchObject({ kind: "input_receipt", mountId: 1, seq: 2, result: "rejected" });
  await expect
    .poll(() => second.records.filter((record) => record.kind === "input_receipt"))
    .toEqual([{ kind: "input_receipt", mountId: 1, seq: 1, result: "accepted" }]);
  expect(written.map(({ command }) => command)).toEqual([
    "resize 80x24",
    `automatic ${kittyHex}`,
    "resize 70x20",
    `automatic ${kittyHex}`,
  ]);
});

test("卸载与断开：卸载放掉该终端的 core 查看流；对端断开放掉全部", async () => {
  const { channels, released } = fakeCore({ t1: [], t2: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
    { kind: "mount", mountId: 2, visible: true, reference: reference("t2") },
  );
  await expect.poll(() => client.records.filter(({ kind }) => kind === "size").length).toBe(2);
  send(channel, { kind: "unmount", mountId: 1 });
  await expect.poll(() => released).toEqual(["t1"]);
  await expect
    .poll(() => client.records)
    .toContainEqual({ kind: "unmounted", mountId: 1, reason: "unmounted" });
  channel.close();
  await expect.poll(() => released.toSorted()).toEqual(["t1", "t2"]);
  expect(channels.size).toBe(0);
});

test("不存在的终端：unmounted terminal_unavailable，通道照常", async () => {
  const { channels } = fakeCore({ t1: [Uint8Array.of(0x41)] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t9") },
    { kind: "mount", mountId: 2, visible: true, reference: reference("t1") },
  );
  await expect.poll(() => client.output(2)).toBe("41");
  expect(client.records).toContainEqual({
    kind: "unmounted",
    mountId: 1,
    reason: "terminal_unavailable",
  });
  expect(client.ended).toEqual([]);
});

test("core 那头的查看流断了但终端还在：unmounted core_unavailable（可重连）；终端真结束才是 terminal_ended", async () => {
  const { channels } = fakeCore(
    { t1: [Uint8Array.of(0x41)], t2: [Uint8Array.of(0x42)] },
    undefined,
    { t1: "live", t2: "finished" },
  );
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(
    channel,
    { kind: "mount", mountId: 1, visible: true, reference: reference("t1") },
    { kind: "mount", mountId: 2, visible: true, reference: reference("t2") },
  );
  await expect
    .poll(() =>
      client.records
        .filter((record) => record.kind === "unmounted")
        .sort((a, b) => a.mountId - b.mountId),
    )
    .toEqual([
      { kind: "unmounted", mountId: 1, reason: "core_unavailable" },
      { kind: "unmounted", mountId: 2, reason: "terminal_ended" },
    ]);
  expect(client.ended).toEqual([]);
});

test("非法记录：通道以 protocol_error 结束，不跳过继续", async () => {
  const { channels, released } = fakeCore({ t1: [] });
  const client = peer();
  const channel = channels.open(ownerAccess(), client.transport);
  send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
  await expect.poll(() => client.records.some(({ kind }) => kind === "size")).toBe(true);
  channel.receive(Uint8Array.of(1, 0, 0, 0, 0x7f));
  expect(client.records.at(-1)).toEqual({ kind: "end", reason: "protocol_error" });
  expect(client.ended).toEqual(["protocol_error"]);
  await expect.poll(() => released).toEqual(["t1"]);
});

test("本机主人会话失效：通道以 session_ended 结束", async () => {
  const { channels } = fakeCore({ t1: [] });
  const client = peer();
  const access = ownerAccess();
  channels.open(access, client.transport);
  access.end();
  await expect.poll(() => client.ended).toEqual(["session_ended"]);
  expect(client.records.at(-1)).toEqual({ kind: "end", reason: "session_ended" });
});

// ---- Trusted device: real Access ----

function signedProof(
  purpose: ProofPurpose,
  challenge: string,
  key: { privateKey: KeyObject; publicKey: KeyObject },
): DeviceProof {
  const jwk = key.publicKey.export({ format: "jwk" });
  const signature = sign("sha256", Buffer.from(proofMessage(purpose, challenge)), {
    key: key.privateKey,
    dsaEncoding: "ieee-p1363",
  });
  return {
    challenge,
    key: { kty: "EC", crv: "P-256", x: String(jwk.x), y: String(jwk.y) },
    signature: signature.toString("base64url"),
  };
}

/** A Trusted device joined via ticket on real Access: returns session and device key. */
async function trustedDevice() {
  const root = mkdtempSync(join(tmpdir(), "sigo-data-channel-"));
  roots.push(root);
  const access = new Access(root);
  const key = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { ticket } = access.issueTicket();
  const challenge = access.issueChallenge("ticket");
  if (!challenge) throw new Error("拿不到挑战。");
  const redeemed = access.redeemTicket({ ...signedProof("ticket", challenge, key), ticket });
  if (typeof redeemed === "string") throw new Error(`ticket 兑换失败：${redeemed}`);
  const deviceId = access.listDevices()[0]?.id;
  if (!deviceId) throw new Error("没有受信设备。");
  /** Present an `observe` proof for this device's session. */
  const observeProof = () => {
    const issued = access.issueChallenge("observe", redeemed.session);
    if (!issued) throw new Error("拿不到挑战。");
    return signedProof("observe", issued, key);
  };
  return { access, root, session: redeemed.session, deviceId, observeProof };
}

function deviceWorkbenchAccess(access: Access, session: string | undefined) {
  return deviceAccess({
    options: { access, watchCore: () => () => undefined },
    session,
  });
}

test("受信设备出示 observe 证明才能打开；撤权时已开通道立即以 access_revoked 结束", async () => {
  const { channels, released } = fakeCore({ t1: [Uint8Array.of(0x41)] });
  const device = await trustedDevice();
  try {
    const workbench = deviceWorkbenchAccess(device.access, device.session);
    // Missing proof, wrong proof, or missing session: none can open.
    expect(await channels.authorize(workbench, undefined)).toBe("invalid_request");
    const other = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const forged = signedProof(
      "observe",
      device.access.issueChallenge("observe", device.session) ?? "",
      other,
    );
    expect(await channels.authorize(workbench, forged)).toBe("invalid_proof");
    expect(
      await channels.authorize(
        deviceWorkbenchAccess(device.access, undefined),
        device.observeProof(),
      ),
    ).toBe("session_required");

    expect(await channels.authorize(workbench, device.observeProof())).toBeUndefined();
    const client = peer();
    const channel = channels.open(workbench, client.transport);
    send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
    await expect.poll(() => client.output(1)).toBe("41");

    device.access.revokeLocalDevice(device.deviceId);
    expect(client.ended).toEqual(["access_revoked"]);
    expect(client.records.at(-1)).toEqual({ kind: "end", reason: "access_revoked" });
    await expect.poll(() => released).toEqual(["t1"]);
    // After revocation, presenting a proof with the same session still cannot open.
    expect(await channels.authorize(workbench, undefined)).toBe("session_required");
  } finally {
    device.access.close();
  }
});

test("另一个进程（sigo devices revoke）撤销设备：已开通道靠文件通知以 access_revoked 结束，不靠轮询", async () => {
  const { channels } = fakeCore({ t1: [Uint8Array.of(0x41)] });
  const device = await trustedDevice();
  // CLI opens the same state directory in its own process to revoke; Host daemon's Access does not receive an in-process callback.
  const cli = new Access(device.root);
  // Freeze timers before opening the channel: polling implementations never fire, so only filesystem notifications can close the channel. Avoids wall-clock bounds under load.
  // Wait on the close event after revoke rather than expect.poll (poll advances timers under fake clocks, which would let polling pass).
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval"] });
  try {
    const workbench = deviceWorkbenchAccess(device.access, device.session);
    expect(await channels.authorize(workbench, device.observeProof())).toBeUndefined();
    const client = peer();
    const channel = channels.open(workbench, client.transport);
    send(channel, { kind: "mount", mountId: 1, visible: true, reference: reference("t1") });
    await expect.poll(() => client.output(1)).toBe("41");

    cli.revokeLocalDevice(device.deviceId);
    await expect(client.closed).resolves.toBe("access_revoked");
    expect(client.ended).toEqual(["access_revoked"]);
  } finally {
    vi.useRealTimers();
    cli.close();
    device.access.close();
  }
});

test("an expired session ends the channel without revoking the device", async () => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  try {
    const { channels } = fakeCore({ t1: [] });
    const device = await trustedDevice();
    try {
      // Channel opens half a second after session issuance: per-second polling would fire half a second after expiry.
      vi.advanceTimersByTime(500);
      const workbench = deviceWorkbenchAccess(device.access, device.session);
      const client = peer();
      channels.open(workbench, client.transport);
      vi.advanceTimersByTime(SESSION_LIFETIME_SECONDS * 1000 - 501);
      expect(client.ended).toEqual([]);
      vi.advanceTimersByTime(2);
      expect(client.ended).toEqual(["session_ended"]);
    } finally {
      device.access.close();
    }
  } finally {
    vi.useRealTimers();
  }
});

// ---- Image paste (SIGO-288, ADR-0027) ----
