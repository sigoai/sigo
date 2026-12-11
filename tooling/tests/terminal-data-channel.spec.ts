import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import {
  decodeDownstreamRecord,
  encodeTerminalRecords,
  TERMINAL_RECORDS_PATH,
  TERMINAL_RECORDS_PROTOCOL,
  TERMINAL_RECORDS_VERSION,
  TerminalRecordReader,
  type DownstreamRecord,
  type UpstreamRecord,
} from "../../contexts/terminals/src/contract.ts";
import { cleanUp, coreRpc, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-284: Host daemon local binary WebSocket data channel (ADR-0028). `sigo start` launches a real Host daemon,
// and Node opens `/api/terminal/records` as Local owner to assert wire records and external PTY results:
// - Handshake auth (cookie, Origin, subprotocol) works with the protocol fixture;
// - Multiple terminals mounted on one channel match bytes written by programs to PTY byte-for-byte (real core; emit-bytes.py's own file copy is the independent ground truth);
// - After one take+RESIZE record, input records are written to PTY in order (real core; probe.py's keys and grid).
// Trusted device observe proof and immediate close on revocation are covered in apps/host-daemon/test/terminal-data-channel.test.ts (real Access).

test.setTimeout(120_000);

const hc = process.env.SIGO_TEST_HC;
const emitter = fileURLToPath(new URL("./emit-bytes.py", import.meta.url));

/** Redeem a Local owner cookie like `sigo open`. */
async function ownerCookie(local: LocalEnvironment) {
  const credential = readLocalCredential(String(local.env.SIGO_STATE_DIR));
  if (!credential) throw new Error("没有本机凭据。");
  const response = await fetch(new URL("/api/local/session", local.origin), {
    method: "POST",
    headers: { Origin: local.origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
  });
  const cookie = response.headers.getSetCookie()[0]?.split(";")[0];
  if (!cookie) throw new Error(`兑换失败：${response.status}`);
  return cookie;
}

/** Send a WebSocket upgrade request and check only the handshake result (101 or error status and code). */
function upgrade(origin: string, headers: Record<string, string>) {
  return new Promise<{ status: number; error?: string; protocol?: string }>((resolve, reject) => {
    const request = httpRequest(new URL(TERMINAL_RECORDS_PATH, origin), {
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": Buffer.alloc(16, 7).toString("base64"),
        ...headers,
      },
    });
    request.once("upgrade", (response, socket) => {
      socket.destroy();
      resolve({
        status: response.statusCode ?? 0,
        protocol: String(response.headers["sec-websocket-protocol"]),
      });
    });
    request.once("response", (response) => {
      let body = "";
      response.setEncoding("utf8").on("data", (chunk: string) => (body += chunk));
      response.once("end", () => {
        const parsed: unknown = JSON.parse(body || "{}");
        const error =
          typeof parsed === "object" && parsed && "error" in parsed
            ? String(parsed.error)
            : undefined;
        resolve({ status: response.statusCode ?? 0, ...(error && { error }) });
      });
    });
    request.once("error", reject);
    request.end();
  });
}

/** Node-side data channel client: receives downstream records and concatenates terminal bytes per mount. */
async function openChannel(origin: string, cookie: string) {
  const url = new URL(TERMINAL_RECORDS_PATH, origin);
  url.protocol = "ws:";
  // Node's WebSocket (undici) accepts extra request headers: Local owner cookie and local page Origin.
  const socket = new WebSocket(url, {
    protocols: [TERMINAL_RECORDS_PROTOCOL],
    headers: { Cookie: cookie, Origin: origin },
  } as unknown as string[]);
  socket.binaryType = "arraybuffer";
  const reader = new TerminalRecordReader(decodeDownstreamRecord);
  const records: DownstreamRecord[] = [];
  socket.addEventListener("message", (event) => {
    if (event.data instanceof ArrayBuffer) records.push(...reader.push(new Uint8Array(event.data)));
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  return {
    records,
    send(...upstream: UpstreamRecord[]) {
      socket.send(encodeTerminalRecords(upstream));
    },
    output(mountId: number) {
      return Buffer.concat(
        records.flatMap((record) =>
          record.kind === "output" && record.mountId === mountId ? [record.data] : [],
        ),
      );
    },
    close: () => socket.close(),
  };
}

test("数据通道握手：没有本机主人 cookie、跨站 Origin、子协议不对都打不开；本机主人打开后先收到 hello", async () => {
  const root = mkdtempSync("/tmp/hb-records-auth-");
  const core = await startCore(join(root, "core"), "records-auth");
  let local: LocalEnvironment | undefined;
  try {
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const cookie = await ownerCookie(local);
    const protocol = { "Sec-WebSocket-Protocol": TERMINAL_RECORDS_PROTOCOL };
    expect(await upgrade(local.origin, { ...protocol, Origin: local.origin })).toEqual({
      status: 403,
      error: "local_owner_required",
    });
    expect(
      await upgrade(local.origin, { ...protocol, Cookie: cookie, Origin: "https://evil.example" }),
    ).toEqual({ status: 403, error: "wrong_origin" });
    expect(
      await upgrade(local.origin, {
        "Sec-WebSocket-Protocol": "sigo.terminal-records.v0",
        Cookie: cookie,
        Origin: local.origin,
      }),
    ).toEqual({ status: 426, error: "terminal_records_protocol_mismatch" });
    expect(
      await upgrade(local.origin, { ...protocol, Cookie: cookie, Origin: local.origin }),
    ).toEqual({
      status: 101,
      protocol: TERMINAL_RECORDS_PROTOCOL,
    });

    const channel = await openChannel(local.origin, cookie);
    await expect
      .poll(() => channel.records[0])
      .toEqual({
        kind: "hello",
        version: TERMINAL_RECORDS_VERSION,
        maxRecordBytes: 65600,
      });
    channel.close();
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("一条通道挂三个终端（真实 core）：每个终端收到的字节与程序写进 PTY 的逐字节一致，互不串流", async () => {
  test.skip(!hc, "需要 SIGO_TEST_HC：终端字节要真实 PTY 与 core 转发");
  const root = mkdtempSync("/tmp/hb-records-bytes-");
  const core = await startCore(join(root, "core"), "records-probe");
  let local: LocalEnvironment | undefined;
  try {
    const emitters = await Promise.all(
      [1, 2].map(async (seed) => {
        const reply = (await coreRpc(core.socketPath, "terminal.run", {
          argv: [
            "python3",
            emitter,
            String(seed),
            join(root, `go-${seed}`),
            join(root, `payload-${seed}`),
          ],
          name: `emit-${seed}`,
          no_parent: true,
          no_notify: true,
        })) as { result?: { address?: string } };
        const address = reply.result?.address;
        if (!address) throw new Error(`起不了输出程序：${JSON.stringify(reply)}`);
        return { seed, address };
      }),
    );
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { coreId } = await coreDirectory(local);
    const channel = await openChannel(local.origin, await ownerCookie(local));
    const reference = (address: string) => ({
      environmentId: local!.environmentId,
      coreId,
      address,
    });
    channel.send(
      { kind: "mount", mountId: 11, visible: false, reference: reference(emitters[0]!.address) },
      { kind: "mount", mountId: 12, visible: false, reference: reference(emitters[1]!.address) },
      { kind: "mount", mountId: 13, visible: false, reference: reference("t7") },
    );
    await expect
      .poll(() =>
        channel.records
          .filter(({ kind }) => kind === "mounted")
          .map((record) => "mountId" in record && record.mountId),
      )
      .toEqual(expect.arrayContaining([11, 12, 13]));
    for (const { seed } of emitters) writeFileSync(join(root, `go-${seed}`), "");

    for (const [index, { seed }] of emitters.entries()) {
      const mountId = 11 + index;
      await expect
        .poll(() => channel.output(mountId).includes("<<END>>"), { timeout: 20_000 })
        .toBe(true);
      const received = channel.output(mountId);
      const begin = received.indexOf("<<BEGIN>>") + "<<BEGIN>>".length;
      const payload = readFileSync(join(root, `payload-${seed}`));
      expect(payload.length).toBeGreaterThan(150_000);
      expect(received.subarray(begin, received.indexOf("<<END>>")).equals(payload)).toBe(true);
      // Bytes from the other emitter did not bleed into this mount.
      expect(received.includes(`seed${3 - seed}-`)).toBe(false);
    }
    // Large output chunks are split into multiple records within the per-record size cap.
    const sizes = channel.records.flatMap((record) =>
      record.kind === "output" && record.mountId === 11 ? [record.data.length] : [],
    );
    expect(Math.max(...sizes)).toBeLessThanOrEqual(64 * 1024);
    channel.close();
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("接管+RESIZE 一条记录后输入记录按顺序写进 PTY（真实 core，探针 keys 与 grid）", async () => {
  test.skip(!hc, "需要 SIGO_TEST_HC：探针读真实 PTY 的字节与尺寸");
  const root = mkdtempSync("/tmp/hb-records-input-");
  const core = await startCore(join(root, "core"), "records-input");
  let local: LocalEnvironment | undefined;
  try {
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { coreId } = await coreDirectory(local);
    const channel = await openChannel(local.origin, await ownerCookie(local));
    channel.send({
      kind: "mount",
      mountId: 1,
      // Only taking control on a visible mount counts as attention; taking control on a background mount only reserves dimensions (SIGO-299).
      visible: true,
      reference: { environmentId: local.environmentId, coreId, address: "t7" },
    });
    await expect.poll(() => channel.records.some((record) => record.kind === "control")).toBe(true);
    const before = await core.probe();

    channel.send({ kind: "take", mountId: 1, takeId: 1, cols: 101, rows: 31 });
    await expect
      .poll(() =>
        channel.records.find((record) => record.kind === "control" && record.takeId === 1),
      )
      .toMatchObject({ take: "taken", owner: "self" });
    const taken = channel.records.find(
      (record) => record.kind === "control" && record.takeId === 1,
    );
    if (taken?.kind !== "control") throw new Error("没有接管回执。");

    // 40 input records sent at once: ASCII, multi-byte CJK across records, and control characters.
    const pieces = Array.from({ length: 40 }, (_, index) =>
      Buffer.from(index % 3 === 0 ? `你${index}` : index % 3 === 1 ? `k${index}` : "\x03"),
    );
    channel.send(
      ...pieces.map(
        (data, index) =>
          ({ kind: "input", mountId: 1, epoch: taken.epoch, seq: index + 1, data }) as const,
      ),
    );
    const expected = Buffer.concat(pieces).toString("hex");
    await expect.poll(async () => (await core.probe()).keys).toBe(before.keys + expected);
    expect((await core.probe()).grid).toEqual([101, 31]);
    expect((await core.probe()).pid).toBe(before.pid);
    channel.close();
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

/** Local owner reads the terminal directory and picks the single core's ID. */
async function coreDirectory(local: LocalEnvironment) {
  const owner = await local.owner();
  const directory = (await (await owner("/api/terminals")).json()) as {
    cores: { coreId: string }[];
  };
  const core = directory.cores[0];
  if (!core) throw new Error("目录里没有 core。");
  return core;
}
