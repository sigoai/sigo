import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { issueLocalOwnerToken, readLocalCredential } from "@sigo/access/server";
import {
  listCoreCandidates,
  loadCoreSelection,
  resetEnvironmentStateCache,
  saveCoreSelection,
} from "@sigo/environment/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";

// Core source precedence: explicit HC_SOCKET -> saved selection in state directory -> local scan. Verified via startHostDaemon public entrypoint;
// core uses a protocol stub replying only to hello and terminal.list, with scan directory pointed at a temporary XDG_RUNTIME_DIR.

let root: string;
const servers: Server[] = [];
const hostDaemons: HostDaemon[] = [];

/** Core stub supporting only hello and terminal.list; coreId is provided by the test to distinguish cores. */
async function fakeCore(socketPath: string, coreId: string) {
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    let pending = "";
    socket.setEncoding("utf8").on("data", (chunk: string) => {
      pending += chunk;
      let newline = pending.indexOf("\n");
      while (newline >= 0) {
        const { id, method } = JSON.parse(pending.slice(0, newline)) as {
          id: number;
          method: string;
        };
        pending = pending.slice(newline + 1);
        const result =
          method === "hello"
            ? { core: { id: coreId }, generation: 1, framed: false }
            : { terminals: [{ address: "t1", name: coreId, state: "live" }] };
        socket.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
        newline = pending.indexOf("\n");
      }
    });
  });
  server.listen(socketPath);
  await once(server, "listening");
  servers.push(server);
}

async function start(stateDirectory: string) {
  const result = await startHostDaemon({ host: "cli", stateDirectory, port: 0 });
  if (result.kind !== "started")
    throw new Error(`Host daemon already running: ${result.holder.pid}`);
  hostDaemons.push(result.hostDaemon);
  return result.hostDaemon;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-core-"));
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  vi.stubEnv("XDG_RUNTIME_DIR", root);
  vi.stubEnv("XDG_STATE_HOME", root);
  vi.stubEnv("HC_SOCKET", undefined);
  vi.stubEnv("HC_SESSION", undefined);
});

afterEach(async () => {
  await Promise.all(hostDaemons.splice(0).map((hostDaemon) => hostDaemon.stop()));
  await Promise.all(
    servers.splice(0).map(async (server) => {
      const closed = once(server, "close");
      server.close();
      await closed;
    }),
  );
  vi.unstubAllEnvs();
  resetEnvironmentStateCache();
  rmSync(root, { recursive: true, force: true });
});

test("保存的选择优先于本机扫描", async () => {
  await fakeCore(join(root, "herdr-core", "scanned.sock"), "scanned-core");
  const chosen = join(root, "chosen.sock");
  await fakeCore(chosen, "chosen-core");
  const state = join(root, "state");
  saveCoreSelection(state, chosen);

  const hostDaemon = await start(state);

  expect(await hostDaemon.core()).toEqual({
    source: { kind: "selected", sockets: [chosen] },
    state: "reachable",
    coreIds: ["chosen-core"],
  });
});

test("HC_SOCKET 优先于保存的选择", async () => {
  const chosen = join(root, "chosen.sock");
  await fakeCore(chosen, "chosen-core");
  const explicit = join(root, "explicit.sock");
  await fakeCore(explicit, "explicit-core");
  const state = join(root, "state");
  saveCoreSelection(state, chosen);
  vi.stubEnv("HC_SOCKET", explicit);

  const hostDaemon = await start(state);

  expect(await hostDaemon.core()).toEqual({
    source: { kind: "explicit", sockets: [explicit] },
    state: "reachable",
    coreIds: ["explicit-core"],
  });
});

test("保存的 core 不在时报告不可达，不回退到扫描", async () => {
  await fakeCore(join(root, "herdr-core", "scanned.sock"), "scanned-core");
  const missing = join(root, "gone.sock");
  const state = join(root, "state");
  saveCoreSelection(state, missing);

  const hostDaemon = await start(state);

  expect(await hostDaemon.core()).toEqual({
    source: { kind: "selected", sockets: [missing] },
    state: "unreachable",
  });
});

test("没选过 core 时用本机扫描", async () => {
  const scanned = join(root, "herdr-core", "scanned.sock");
  await fakeCore(scanned, "scanned-core");

  const hostDaemon = await start(join(root, "state"));

  expect(await hostDaemon.core()).toEqual({
    source: { kind: "scanned", sockets: [scanned] },
    state: "reachable",
    coreIds: ["scanned-core"],
  });
});

test("保存选择时拒绝相对路径", () => {
  expect(() => saveCoreSelection(join(root, "state"), "relative.sock")).toThrow(/absolute/);
});

test("保存的选择被改坏时按非法记录拒绝，不当作没选过", () => {
  const state = join(root, "state");
  saveCoreSelection(state, join(root, "chosen.sock"));
  const database = new DatabaseSync(join(state, "environment.sqlite"));
  database.prepare("UPDATE core_selection SET socket = ?").run(42);
  database.close();
  resetEnvironmentStateCache(state);

  expect(() => loadCoreSelection(state)).toThrow(/socket path/);
});

test("给出已扫描的 socket 时只探测这些，不再扫描本机", async () => {
  await fakeCore(join(root, "herdr-core", "other.sock"), "other-core");
  const given = join(root, "given.sock");
  await fakeCore(given, "given-core");

  expect(await listCoreCandidates({ scanned: [given] })).toEqual([
    { socket: given, state: "reachable", coreId: "given-core", terminals: 1 },
  ]);
});

/** Local owner: sign a token like `sigo open`, redeem a cookie, then POST as the local page. */
async function ownerApi(stateDirectory: string, hostDaemon: HostDaemon) {
  const origin = `http://127.0.0.1:${hostDaemon.port}`;
  const credential = readLocalCredential(stateDirectory);
  if (!credential) throw new Error("没有本机凭据。");
  const redeemed = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
  });
  const cookie = redeemed.headers.getSetCookie()[0]?.split(";")[0] ?? "";
  return async (path: string, body: object = {}) => {
    const response = await fetch(new URL(path, origin), {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
}

test("本机主人经 API 改选 core：保存选择，目录改读新 core，连接日志记一条改选", async () => {
  const first = join(root, "herdr-core", "first.sock");
  const second = join(root, "herdr-core", "second.sock");
  await fakeCore(first, "first-core");
  await fakeCore(second, "second-core");
  const state = join(root, "state");
  const hostDaemon = await start(state);
  const api = await ownerApi(state, hostDaemon);

  const before = await api("/api/terminals");
  expect(
    (before.body as { cores: { coreId: string }[] }).cores.map(({ coreId }) => coreId).sort(),
  ).toEqual(["first-core", "second-core"]);
  expect((await api("/api/core")).body).toMatchObject({
    current: { source: { kind: "scanned" }, state: "reachable" },
    candidates: expect.arrayContaining([
      { socket: first, state: "reachable", coreId: "first-core", terminals: 1 },
      { socket: second, state: "reachable", coreId: "second-core", terminals: 1 },
    ]) as unknown,
  });

  expect(await api("/api/core/select", { socket: join(root, "elsewhere.sock") })).toEqual({
    status: 200,
    body: { outcome: "not_found" },
  });
  expect(await api("/api/core/select", { socket: "relative.sock" })).toEqual({
    status: 400,
    body: { error: "invalid_request" },
  });
  expect(await api("/api/core/select", { socket: second })).toEqual({
    status: 200,
    body: { outcome: "selected" },
  });

  expect(loadCoreSelection(state)).toBe(second);
  const after = await api("/api/terminals");
  expect((after.body as { cores: { coreId: string }[] }).cores.map(({ coreId }) => coreId)).toEqual(
    ["second-core"],
  );
  const logBody = (await api("/api/core/log")).body as {
    entries: {
      at: number;
      kind: string;
      detail: string;
      scope?: string;
      stage?: string;
      outcome?: string;
    }[];
  };
  expect(logBody.entries.some((entry) => entry.kind === "unreachable")).toBe(false);
  const selectedIndex = logBody.entries.findIndex(
    (entry) => entry.kind === "selected" && entry.detail === second,
  );
  expect(selectedIndex).toBeGreaterThan(0);
  expect(logBody.entries.slice(0, selectedIndex).some((entry) => entry.kind === "connected")).toBe(
    true,
  );
  // After re-selecting, read directory again: connecting to the new core records another structured connection entry.
  expect(logBody.entries.slice(selectedIndex + 1)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "connected",
        scope: "local_core",
        detail: expect.stringContaining(second) as unknown,
      }),
    ]),
  );
});

test("HC_SOCKET 指定 core 时改选被拒（explicit），不写选择", async () => {
  const explicit = join(root, "explicit.sock");
  await fakeCore(explicit, "explicit-core");
  vi.stubEnv("HC_SOCKET", explicit);
  const state = join(root, "state");
  const hostDaemon = await start(state);
  const api = await ownerApi(state, hostDaemon);

  expect(await api("/api/core/select", { socket: explicit })).toEqual({
    status: 200,
    body: { outcome: "explicit" },
  });
  expect(loadCoreSelection(state)).toBeUndefined();
});
