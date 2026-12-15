import { execFile } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { createConnection } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { issueLocalOwnerToken, readLocalCredential } from "../../contexts/access/src/server.ts";
import { LOCAL_CHANNEL_PATH, LOCAL_CHANNEL_PROTOCOL } from "../../contexts/relay/src/contract.ts";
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
import { captureScreen, cleanUp, coreRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { isProtoTestBackend } from "./proto-backend/index.ts";
import { openRecordsChannel } from "./records-channel.ts";
import {
  activeWorkerPids,
  stagedReleaseBinary,
  stageWorkerRelease,
} from "./worker-upgrade-fixture.ts";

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
function upgrade(origin: string, headers: Record<string, string>, path = TERMINAL_RECORDS_PATH) {
  return new Promise<{ status: number; error?: string; protocol?: string }>((resolve, reject) => {
    const request = httpRequest(new URL(path, origin), {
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
  if (isProtoTestBackend()) {
    const channel = await openRecordsChannel(origin, cookie);
    return {
      records: channel.records,
      disconnected: () => channel.closed,
      send(...upstream: UpstreamRecord[]) {
        channel.send(...upstream);
      },
      output(mountId: number) {
        return channel.output(mountId);
      },
      async close() {
        channel.close();
        await channel.closed;
      },
    };
  }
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
    disconnected: () => once(socket, "close"),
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
    async close() {
      if (socket.readyState === WebSocket.CLOSED) return;
      const closed = once(socket, "close");
      socket.close();
      await closed;
    },
  };
}

test("数据通道握手：没有本机主人 cookie、跨站 Origin、子协议不对都打不开；本机主人打开后先收到 hello", async () => {
  const root = mkdtempSync("/tmp/hb-records-auth-");
  const core = await startCore(join(root, "core"), "records-auth");
  let local: LocalEnvironment | undefined;
  try {
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const cookie = await ownerCookie(local);
    const wsPath = isProtoTestBackend() ? LOCAL_CHANNEL_PATH : TERMINAL_RECORDS_PATH;
    const wsProtocol = isProtoTestBackend() ? LOCAL_CHANNEL_PROTOCOL : TERMINAL_RECORDS_PROTOCOL;
    const mismatchError = isProtoTestBackend()
      ? "stream_protocol_mismatch"
      : "terminal_records_protocol_mismatch";
    const protocol = { "Sec-WebSocket-Protocol": wsProtocol };
    expect(await upgrade(local.origin, { ...protocol, Origin: local.origin }, wsPath)).toEqual({
      status: 403,
      error: "local_owner_required",
    });
    expect(
      await upgrade(
        local.origin,
        { ...protocol, Cookie: cookie, Origin: "https://evil.example" },
        wsPath,
      ),
    ).toEqual({ status: 403, error: "wrong_origin" });
    expect(
      await upgrade(
        local.origin,
        {
          "Sec-WebSocket-Protocol": "sigo.terminal-records.v0",
          Cookie: cookie,
          Origin: local.origin,
        },
        wsPath,
      ),
    ).toEqual({ status: 426, error: mismatchError });
    expect(
      await upgrade(local.origin, { ...protocol, Cookie: cookie, Origin: local.origin }, wsPath),
    ).toEqual({
      status: 101,
      protocol: wsProtocol,
    });

    const channel = await openChannel(local.origin, cookie);
    await expect
      .poll(() => channel.records[0])
      .toEqual({
        kind: "hello",
        version: TERMINAL_RECORDS_VERSION,
        maxRecordBytes: 65600,
      });
    await channel.close();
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
    await channel.close();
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
    await channel.close();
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

test("terminal channel resumes around a real PTY and delivers queued keys in order", async () => {
  test.skip(!hc, "Requires SIGO_TEST_HC and the isolated PTY probe.");
  const root = mkdtempSync("/tmp/hb-records-resume-");
  const core = await startCore(join(root, "core"), "records-resume");
  let local: LocalEnvironment | undefined;
  try {
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const { coreId } = await coreDirectory(local);
    const cookie = await ownerCookie(local);
    const reference = { environmentId: local.environmentId, coreId, address: "t7" };
    const initial = await openChannel(local.origin, cookie);
    initial.send({ kind: "mount", mountId: 1, visible: true, reference, resume: {} });
    await expect.poll(() => initial.output(1).includes("KEYS[]")).toBe(true);
    const started = initial.records.find((record) => record.kind === "resume_started");
    if (!started) throw new Error("Missing stream cursor");
    const before = await core.probe();
    await initial.close();
    const cursor = { id: started.id, offset: initial.output(1).length };

    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "m",
      force: true,
      wait: false,
    });
    await expect.poll(async () => (await core.probe()).keys).toBe("6d0d");

    const resumed = await openChannel(local.origin, cookie);
    resumed.send({ kind: "mount", mountId: 1, visible: true, reference, resume: { cursor } });
    await expect.poll(() => resumed.output(1).toString()).toContain("KEYS[6d0d]");
    expect(resumed.records).toContainEqual({
      kind: "resume_started",
      mountId: 1,
      ...cursor,
      snapshot: false,
    });
    expect(
      resumed
        .output(1)
        .toString()
        .match(/KEYS\[6d0d\]/g),
    ).toHaveLength(1);
    expect(resumed.output(1).includes("KEYS[]")).toBe(false);

    const [cols, rows] = before.grid;
    resumed.send({ kind: "take", mountId: 1, takeId: 1, cols, rows, resume: true });
    const taken = () =>
      resumed.records.find((record) => record.kind === "control" && record.takeId === 1);
    await expect.poll(taken).toMatchObject({ take: "taken", owner: "self" });
    const result = taken();
    if (result?.kind !== "control") throw new Error("Missing guarded take reply");
    resumed.send(
      { kind: "input", mountId: 1, epoch: result.epoch, seq: 1, data: Buffer.from("a") },
      { kind: "input", mountId: 1, epoch: result.epoch, seq: 2, data: Buffer.from("你") },
      { kind: "input", mountId: 1, epoch: result.epoch, seq: 3, data: Buffer.from("b") },
    );
    await expect.poll(async () => (await core.probe()).keys).toBe("6d0d61e4bda062");
    const after = await core.probe();
    expect(after.pid).toBe(before.pid);
    expect(after.grid).toEqual(before.grid);
    await resumed.close();
  } finally {
    await cleanUp(
      () => local?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

/** Keep HTTP requests connected while interrupting only the actual terminal transport. */
async function terminalTransportProxy(origin: string) {
  const target = new URL(origin);
  const sockets = new Set<Duplex>();
  let offline = false;
  let attempts = 0;
  const server = createServer((incoming, outgoing) => {
    const upstream = httpRequest(
      new URL(incoming.url ?? "/", origin),
      {
        method: incoming.method,
        headers: {
          ...incoming.headers,
          host: target.host,
          ...(incoming.headers.origin && { origin }),
        },
      },
      (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      },
    );
    upstream.on("error", () => outgoing.destroy());
    outgoing.on("close", () => upstream.destroy());
    incoming.pipe(upstream);
  });
  server.on("upgrade", (request, downstream, head) => {
    attempts += 1;
    if (offline) {
      downstream.destroy();
      return;
    }
    const upstream = createConnection({ host: target.hostname, port: Number(target.port) });
    sockets.add(downstream);
    downstream.once("close", () => {
      sockets.delete(downstream);
      upstream.destroy();
    });
    upstream.once("close", () => downstream.destroy());
    upstream.on("error", () => downstream.destroy());
    downstream.on("error", () => upstream.destroy());
    const headers = { ...request.headers, host: target.host, origin };
    const requestHead = Object.entries(headers)
      .flatMap(([key, values]) =>
        (Array.isArray(values) ? values : [values]).flatMap((value) =>
          value !== undefined ? [`${key}: ${value}`] : [],
        ),
      )
      .join("\r\n");
    upstream.write(`GET ${request.url} HTTP/1.1\r\n${requestHead}\r\n\r\n`);
    upstream.write(head);
    downstream.pipe(upstream).pipe(downstream);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing proxy address");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    attempts: () => attempts,
    drop() {
      offline = true;
      for (const socket of sockets) socket.destroy();
    },
    restore() {
      offline = false;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("Web keeps the previous terminal frame and delivers keys typed during a transport drop", async ({
  page,
}) => {
  test.skip(!hc, "Requires SIGO_TEST_HC and the isolated PTY probe.");
  const root = mkdtempSync("/tmp/hb-browser-resume-");
  const core = await startCore(join(root, "core"), "browser-resume");
  let local: LocalEnvironment | undefined;
  let proxy: Awaited<ReturnType<typeof terminalTransportProxy>> | undefined;
  try {
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    proxy = await terminalTransportProxy(local.origin);
    const screen = await captureScreen(page);
    // Browser cookies are scoped to the loopback hostname and can be reused on the proxy's port.
    await local.signIn(page);
    const href = new URL(new URL(local.href).pathname, proxy.origin);
    await page.goto(href.href);
    await page.getByRole("link", { name: "browser-resume" }).click();
    await expect.poll(screen).toContain("KEYS[]");
    const viewport = page.getByRole("region", { name: "Terminal screen" });
    await viewport.press("Enter");
    await page.keyboard.type("a");
    await expect.poll(async () => (await core.probe()).keys).toBe("61");
    await expect.poll(screen).toContain("KEYS[61]");
    const before = await core.probe();

    const attempts = proxy.attempts();
    proxy.drop();
    await expect.poll(proxy.attempts).toBeGreaterThan(attempts);
    await expect.poll(screen).toContain("KEYS[61]");
    await page.keyboard.type("bc");
    expect((await core.probe()).keys).toBe("61");
    proxy.restore();
    await expect.poll(async () => (await core.probe()).keys).toBe("616263");
    await expect.poll(screen).toContain("KEYS[616263]");
    const after = await core.probe();
    expect(after.pid).toBe(before.pid);
    expect(after.grid).toEqual(before.grid);
  } finally {
    await cleanUp(
      () => proxy?.close(),
      () => local?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("compiled full-restart upgrade resumes a live terminal and rolls back broken candidates", async ({
  page,
}) => {
  test.skip(!hc, "Requires SIGO_TEST_HC and the isolated PTY probe.");
  const root = mkdtempSync("/tmp/sigo-live-workers-");
  const core = await startCore(join(root, "core"), "live-worker-probe");
  let local: LocalEnvironment | undefined;
  let restartedDaemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    const updater = process.env.SIGO_TEST_CLI_UPDATE;
    const run = promisify(execFile);
    if (updater) {
      await run(compiledSigo(), ["update", "--bootstrap", "--json"], {
        env: { ...process.env, HOME: root },
      });
    }
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({
      root,
      coreSocket: core.socketPath,
      env: { SIGO_DAEMON_MANAGED: "1" },
      ...(updater && {
        daemonExecutable: existsSync(join(root, ".sigo-host", "runtime", "current", "sigo"))
          ? stagedReleaseBinary(root)
          : realpathSync(join(root, ".sigo", "runtime", "current", "sigo")),
      }),
    });
    const { hostDaemon, origin, environmentId, env } = local;
    const port = new URL(origin).port;
    const beforeDaemonPid = hostDaemon.pid;
    if (!beforeDaemonPid) throw new Error("Missing Host daemon PID.");
    const { coreId } = await coreDirectory(local);
    const cookie = await ownerCookie(local);
    const reference = { coreId, environmentId, address: "t7" };
    const initial = await openChannel(origin, cookie);
    initial.send({ kind: "mount", mountId: 1, visible: true, reference, resume: {} });
    await expect.poll(() => initial.output(1).toString()).toContain("KEYS[]");
    const started = initial.records.find((record) => record.kind === "resume_started");
    if (!started) throw new Error("Missing stream cursor.");

    const screen = await captureScreen(page);
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("link", { name: "live-worker-probe" }).click();
    await expect.poll(screen).toContain("KEYS[]");
    const before = await core.probe();

    // Converged single-resident-process topology (ADR-0067, SIGO-769): zero separate companion workers.
    expect(activeWorkerPids(hostDaemon.output(), "Streams")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Access")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Relay")).toEqual([]);
    expect(activeWorkerPids(hostDaemon.output(), "Replica")).toEqual([]);

    const disconnect = initial.disconnected();
    const cursor = { id: started.id, offset: initial.output(1).length };
    let newDaemonPid: number | undefined;
    let updated: Promise<{ stdout: string; stderr: string }> | undefined;

    if (updater) {
      // Signed updater verifies signature, rehearses candidate migrations, and performs full Host daemon restart.
      updated = run(updater, ["status", "--json"], { env, timeout: 35_000 });
      await disconnect;
      const result = await updated;
      expect(result.stderr.trim()).toContain("Updating the Host daemon.");
      const status = z
        .object({ holder: z.object({ pid: z.number() }).optional() })
        .parse(JSON.parse(result.stdout));
      newDaemonPid = status.holder?.pid;
      expect(newDaemonPid).toBeDefined();
      expect(newDaemonPid).not.toBe(beforeDaemonPid);
    } else {
      // Verify a broken candidate fails fast without replacing the serving daemon, then cut over cleanly to the healthy candidate.
      stageWorkerRelease(root, "broken", false, env);
      const broken = runSigoCapture(
        env,
        ["--internal-rehearse-migrations", join(root, "state")],
        "",
        stagedReleaseBinary(root, env),
      );
      expect(broken.code).toBe(23);
      expect(runSigoCapture(env, ["status", "--json"]).stdout).toContain(
        `"pid":${beforeDaemonPid}`,
      );

      stageWorkerRelease(root, "candidate", true, env);
      const candidateBinary = stagedReleaseBinary(root, env);
      await hostDaemon.stop();
      await disconnect;
      restartedDaemon = runHostDaemon({ ...env, SIGO_PORT: port }, 15_000, false, candidateBinary);
      expect(await restartedDaemon.origin).toBe(origin);
      newDaemonPid = restartedDaemon.pid;
      expect(newDaemonPid).toBeDefined();
      expect(newDaemonPid).not.toBe(beforeDaemonPid);
      expect(activeWorkerPids(restartedDaemon.output(), "Streams")).toEqual([]);
      expect(activeWorkerPids(restartedDaemon.output(), "Access")).toEqual([]);
      expect(activeWorkerPids(restartedDaemon.output(), "Relay")).toEqual([]);
      expect(activeWorkerPids(restartedDaemon.output(), "Replica")).toEqual([]);
    }

    const interruptedAt = performance.now();
    await coreRpc(core.socketPath, "terminal.send", {
      terminal: "t7",
      text: "m",
      force: true,
      wait: false,
    });
    const resumed = await openChannel(origin, cookie);
    resumed.send({ kind: "mount", mountId: 1, visible: true, reference, resume: { cursor } });
    await expect
      .poll(() => resumed.output(1).toString(), { intervals: [20], timeout: 5_000 })
      .toContain("KEYS[6d0d]");
    const resumedStart = resumed.records.find((record) => record.kind === "resume_started");
    if (updater && isProtoTestBackend()) {
      // Rust seamless PrepareRestart handoff preserves the 256 KiB resume ring with zero snapshot fallback.
      expect(resumedStart).toMatchObject({
        kind: "resume_started",
        mountId: 1,
        id: cursor.id,
        offset: cursor.offset,
        snapshot: false,
      });
    } else {
      expect(resumedStart).toMatchObject({
        kind: "resume_started",
        mountId: 1,
        offset: 0,
        snapshot: true,
      });
      expect(resumedStart?.id).not.toBe(cursor.id);
    }

    await expect.poll(screen, { intervals: [20], timeout: 10_000 }).toContain("KEYS[6d0d]");
    const elapsed = performance.now() - interruptedAt;

    const viewport = page.getByRole("region", { name: "Terminal screen" });
    await viewport.click();
    await page.keyboard.type("ab");
    await expect.poll(async () => (await core.probe()).keys, { timeout: 10_000 }).toBe("6d0d6162");
    const after = await core.probe();
    expect(after.pid).toBe(before.pid);
    expect(after.grid).toEqual(before.grid);
    expect(runSigoCapture(env, ["status", "--json"]).stdout).toContain(`"pid":${newDaemonPid}`);
    await resumed.close();
    await test.info().attach("full-restart-upgrade", {
      body: JSON.stringify({
        reconnectMs: Math.round(elapsed),
        terminalPid: after.pid,
        beforeDaemonPid,
        afterDaemonPid: newDaemonPid,
      }),
      contentType: "application/json",
    });
  } finally {
    await cleanUp(
      () => restartedDaemon?.stop(),
      () => local?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("full Host daemon restart auto-reconnects local workbench, preserves original PTY, and enforces input boundaries", async ({
  page,
}) => {
  test.skip(!hc, "Requires real herdr-core (SIGO_TEST_HC) to verify full-restart PTY continuity.");
  const root = mkdtempSync("/tmp/sigo-full-restart-pty-");
  const core = await startCore(join(root, "core"), "full-restart-probe");
  let local: LocalEnvironment | undefined;
  let restartedDaemon: ReturnType<typeof runHostDaemon> | undefined;
  try {
    await seedSinglePaneSpace(core.socketPath);
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const port = new URL(local.origin).port;

    const screen = await captureScreen(page);
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("link", { name: "full-restart-probe" }).click();
    await expect.poll(screen, { timeout: 15_000 }).toContain("KEYS[]");

    // 1. Send acknowledged input before restart and confirm exact delivery to original PTY.
    const viewport = page.getByRole("region", { name: "Terminal screen" });
    await viewport.click();
    await page.keyboard.type("a");
    await expect.poll(async () => (await core.probe()).keys).toBe("61");
    await expect.poll(screen).toContain("KEYS[61]");
    const before = await core.probe();

    // 2. Full Host daemon restart on the same pinned port (new daemon PID, same persisted local-owner.key).
    const oldPid = local.hostDaemon.pid;
    await local.hostDaemon.stop();
    // Last rendered frame remains visible while the daemon is stopped.
    expect(await screen()).toContain("KEYS[61]");

    // Type confirmed unsent input while disconnected; it must buffer in the bounded queue and flush once control is regained.
    await page.keyboard.type("b");

    restartedDaemon = runHostDaemon({ ...local.env, SIGO_PORT: port });
    const nextOrigin = await restartedDaemon.origin;
    expect(nextOrigin).toBe(local.origin);
    expect(restartedDaemon.pid).not.toBe(oldPid);

    // 3. Auto-reconnect without manual reload: acked 'a' (61) is NOT resent, buffered 'b' (62) flushes in order, original PTY PID preserved.
    await expect.poll(async () => (await core.probe()).keys, { timeout: 10_000 }).toBe("6162");
    await expect.poll(screen, { timeout: 10_000 }).toContain("KEYS[6162]");

    // 4. Subsequent live typing works immediately on the exact original PTY.
    await page.keyboard.type("c");
    await expect.poll(async () => (await core.probe()).keys, { timeout: 10_000 }).toBe("616263");
    const after = await core.probe();
    expect(after.pid).toBe(before.pid);
    expect(after.grid).toEqual(before.grid);
  } finally {
    await cleanUp(
      () => restartedDaemon?.stop(),
      () => local?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
