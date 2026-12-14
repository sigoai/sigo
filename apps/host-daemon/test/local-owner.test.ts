import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";

import {
  issueLocalOwnerToken,
  LOCAL_CREDENTIAL_FILE,
  LOCAL_OWNER_KEY_FILE,
  LOCAL_TOKEN_TTL_MS,
  loadOrCreateLocalOwnerSecret,
  readLocalCredential,
  rotateLocalOwnerSecret,
} from "@sigo/access/server";
import { decodeTerminalRecords, TERMINAL_RECORDS_VERSION } from "@sigo/terminals/contract";
import { afterEach, beforeEach, expect, test } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";

// Local owner auth (SIGO-160, ADR-0014): observed strictly via startHostDaemon and local listener.
// core socket points to a non-existent path with no account or relay configured, so no outbound traffic occurs; web assets use a stub shell in a temp dir.

let root: string;
let assets: string;
const running: HostDaemon[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-local-owner-"));
  assets = join(root, "web");
  mkdirSync(join(assets, "assets"), { recursive: true });
  writeFileSync(
    join(assets, "index.html"),
    "<!doctype html><html><head></head><body></body></html>",
  );
  writeFileSync(join(assets, "assets", "app.js"), "console.log(1)");
  writeFileSync(
    join(assets, "_headers"),
    "/*\n  Referrer-Policy: no-referrer\n  Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'\n",
  );
});

afterEach(async () => {
  for (const hostDaemon of running.splice(0)) await hostDaemon.stop();
  rmSync(root, { recursive: true, force: true });
});

async function start(stateDirectory = join(root, "state"), extra: { localSecret?: string } = {}) {
  const result = await startHostDaemon({
    host: "cli",
    stateDirectory,
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
    ...extra,
  });
  if (result.kind !== "started") throw new Error("The Host daemon failed to start.");
  running.push(result.hostDaemon);
  return {
    hostDaemon: result.hostDaemon,
    stateDirectory,
    origin: `http://127.0.0.1:${result.hostDaemon.port}`,
  };
}

/** Mimics `sigo open`: read the local credential from the state directory and sign a fresh token. */
function signToken(stateDirectory: string, now?: number) {
  const credential = readLocalCredential(stateDirectory);
  if (!credential) throw new Error("没有本机凭据。");
  return issueLocalOwnerToken(credential, now);
}

function redeem(origin: string, token: string, headers: Record<string, string> = {}) {
  return fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ token }),
  });
}

async function ownerCookie(origin: string, stateDirectory: string) {
  const response = await redeem(origin, signToken(stateDirectory));
  expect(response.status).toBe(200);
  const [set] = response.headers.getSetCookie();
  if (!set) throw new Error("没有 Set-Cookie。");
  return set.split(";")[0] ?? "";
}

function terminals(origin: string, headers: Record<string, string>) {
  return fetch(new URL("/api/terminals", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", ...headers },
    body: "{}",
  });
}

test("凭据文件 0600，写着本机工作台地址；停止后删除", async () => {
  const { hostDaemon, stateDirectory, origin } = await start();
  const file = join(stateDirectory, LOCAL_CREDENTIAL_FILE);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readLocalCredential(stateDirectory)?.origin.origin).toBe(origin);
  await hostDaemon.stop();
  running.splice(0);
  expect(readLocalCredential(stateDirectory)).toBeUndefined();
});

test("一次性 token 兑换成 HttpOnly、SameSite=Strict、Path=/ 的实例 cookie；同一 token 第二次兑换 403", async () => {
  const { stateDirectory, origin } = await start();
  const token = signToken(stateDirectory);
  const first = await redeem(origin, token);
  expect(first.status).toBe(200);
  const [set] = first.headers.getSetCookie();
  expect(set).toMatch(/^sigo_local_[0-9a-f]{24}=[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}; /);
  const attributes = (set ?? "").split(";").map((part) => part.trim().toLowerCase());
  expect(attributes).toContain("httponly");
  expect(attributes).toContain("samesite=strict");
  expect(attributes).toContain("path=/");
  expect(attributes).not.toContain("secure");

  const again = await redeem(origin, token);
  expect(again.status).toBe(403);
  expect(again.headers.getSetCookie()).toEqual([]);
});

test("过期、伪造或格式不对的 token 兑换 403", async () => {
  const { stateDirectory, origin } = await start();
  const expired = signToken(stateDirectory, Date.now() - LOCAL_TOKEN_TTL_MS - 1000);
  expect((await redeem(origin, expired)).status).toBe(403);
  const forged = issueLocalOwnerToken({ secret: "A".repeat(43) });
  expect((await redeem(origin, forged)).status).toBe(403);
  expect((await redeem(origin, "nope")).status).toBe(403);
});

test("带本机主人 cookie 的请求进到工作台接口；没有 cookie 一律 403", async () => {
  const { stateDirectory, origin } = await start();
  const cookie = await ownerCookie(origin, stateDirectory);
  // core does not exist: reaching the endpoint yields 503.
  const authorized = await terminals(origin, { Cookie: cookie });
  expect(authorized.status).toBe(503);

  const anonymous = await terminals(origin, {});
  expect(anonymous.status).toBe(403);
  expect(await anonymous.json()).toEqual({ error: "local_owner_required" });
  // Device enrollment endpoint is also closed to the local browser: trusted devices connect only via Relay tunnel.
  const challenge = await fetch(new URL("/api/approval", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  expect(challenge.status).toBe(403);
  // Forged local owner cookie also gets 403.
  const name = cookie.split("=")[0] ?? "";
  expect((await terminals(origin, { Cookie: `${name}=${"x".repeat(43)}` })).status).toBe(403);
});

test("Host 不是回环地址加端口一律 403（DNS rebinding）", async () => {
  const { stateDirectory, origin, hostDaemon } = await start();
  const cookie = await ownerCookie(origin, stateDirectory);
  const { request } = await import("node:http");
  async function withHost(host: string, method = "POST") {
    return new Promise<number>((resolve, reject) => {
      const call = request(
        {
          hostname: "127.0.0.1",
          port: hostDaemon.port,
          path: method === "GET" ? "/" : "/api/terminals",
          method,
          headers: {
            Host: host,
            Origin: `http://${host}`,
            Cookie: cookie,
            "Content-Type": "application/json",
          },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      );
      call.on("error", reject);
      call.end(method === "GET" ? undefined : "{}");
    });
  }
  expect(await withHost(`evil.example:${hostDaemon.port}`)).toBe(403);
  expect(await withHost(`evil.example:${hostDaemon.port}`, "GET")).toBe(403);
  expect(await withHost(`127.0.0.1:${hostDaemon.port + 1}`)).toBe(403);
  expect(await withHost("127.0.0.1")).toBe(403);
  // Both loopback hostname forms are allowed (Origin matches Host).
  expect(await withHost(`localhost:${hostDaemon.port}`)).toBe(503);
  expect(await withHost(`127.0.0.1:${hostDaemon.port}`, "GET")).toBe(200);
});

test("非 GET 的 Origin 不是本机页面一律 403，带着有效 cookie 也一样", async () => {
  const { stateDirectory, origin, hostDaemon } = await start();
  const cookie = await ownerCookie(origin, stateDirectory);
  for (const evil of [
    "https://evil.example",
    "null",
    `http://127.0.0.1:${hostDaemon.port + 1}`,
    `http://localhost:${hostDaemon.port}`,
  ]) {
    const response = await terminals(origin, { Cookie: cookie, Origin: evil });
    expect({ evil, status: response.status }).toEqual({ evil, status: 403 });
  }
  const missing = await fetch(new URL("/api/terminals", origin), {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/json" },
    body: "{}",
  });
  expect(missing.status).toBe(403);
  // Redeem endpoint also requires local page origin.
  expect(
    (await redeem(origin, signToken(stateDirectory), { Origin: "https://evil.example" })).status,
  ).toBe(403);
});

test("Host daemon restart rotates credentials and invalidates the old cookie", async () => {
  const first = await start();
  const cookie = await ownerCookie(first.origin, first.stateDirectory);
  const secret = readLocalCredential(first.stateDirectory)?.secret;
  await first.hostDaemon.stop();
  running.splice(0);

  const second = await start(first.stateDirectory);
  expect(readLocalCredential(second.stateDirectory)?.secret).not.toBe(secret);
  // Old cookie name stays the same (same state directory), but value is no longer accepted.
  expect((await terminals(second.origin, { Cookie: cookie })).status).toBe(403);
  // Tokens signed with the old credential cannot be redeemed for a new cookie either.
  const stale = issueLocalOwnerToken({ secret: secret ?? "" });
  expect((await redeem(second.origin, stale)).status).toBe(403);
});

test("a dev restart keeps old cookies valid until the local credential changes", async () => {
  const localSecret = "s".repeat(43);
  const first = await start(join(root, "state"), { localSecret });
  const cookie = await ownerCookie(first.origin, first.stateDirectory);
  expect(readLocalCredential(first.stateDirectory)?.secret).toBe(localSecret);
  await first.hostDaemon.stop();
  running.splice(0);

  const again = await start(first.stateDirectory, { localSecret });
  expect((await terminals(again.origin, { Cookie: cookie })).status).toBe(503);
  // Tampered session values are rejected.
  const [name = "", value = ""] = cookie.split("=");
  const tampered = `${name}=${value.slice(0, -1)}${value.endsWith("A") ? "B" : "A"}`;
  expect((await terminals(again.origin, { Cookie: tampered })).status).toBe(403);
  await again.hostDaemon.stop();
  running.splice(0);

  const rotated = await start(first.stateDirectory, { localSecret: "t".repeat(43) });
  expect((await terminals(rotated.origin, { Cookie: cookie })).status).toBe(403);
});

test("persisted local owner secret keeps cookies valid across restarts and rotates explicitly", async () => {
  const stateDirectory = join(root, "persisted-state");
  const secret = loadOrCreateLocalOwnerSecret(stateDirectory);
  expect(loadOrCreateLocalOwnerSecret(stateDirectory)).toBe(secret);
  const keyFile = join(stateDirectory, LOCAL_OWNER_KEY_FILE);
  expect(statSync(keyFile).mode & 0o777).toBe(0o600);

  const first = await start(stateDirectory, { localSecret: secret });
  const cookie = await ownerCookie(first.origin, first.stateDirectory);
  await first.hostDaemon.stop();
  running.splice(0);
  expect(readLocalCredential(stateDirectory)).toBeUndefined();

  const restarted = await start(stateDirectory, {
    localSecret: loadOrCreateLocalOwnerSecret(stateDirectory),
  });
  expect(readLocalCredential(stateDirectory)?.secret).toBe(secret);
  expect((await terminals(restarted.origin, { Cookie: cookie })).status).toBe(503);
  await restarted.hostDaemon.stop();
  running.splice(0);

  const rotatedSecret = rotateLocalOwnerSecret(stateDirectory);
  expect(rotatedSecret).not.toBe(secret);
  expect(loadOrCreateLocalOwnerSecret(stateDirectory)).toBe(rotatedSecret);
  expect(statSync(keyFile).mode & 0o777).toBe(0o600);

  const afterRotate = await start(stateDirectory, { localSecret: rotatedSecret });
  expect((await terminals(afterRotate.origin, { Cookie: cookie })).status).toBe(403);
});

test("the Host daemon rejects a malformed local owner secret", async () => {
  await expect(start(join(root, "state"), { localSecret: "short" })).rejects.toThrow(
    "Local owner secret must be 43 base64url characters.",
  );
});

test("两个状态目录的实例 cookie 名不同，各自认自己的 cookie", async () => {
  const a = await start(join(root, "a"));
  const b = await start(join(root, "b"));
  const cookieA = await ownerCookie(a.origin, a.stateDirectory);
  const cookieB = await ownerCookie(b.origin, b.stateDirectory);
  expect(cookieA.split("=")[0]).not.toBe(cookieB.split("=")[0]);
  // Browser sends both cookies for the same hostname to both ports: each instance accepts only its own.
  const both = `${cookieA}; ${cookieB}`;
  expect((await terminals(a.origin, { Cookie: both })).status).toBe(503);
  expect((await terminals(b.origin, { Cookie: both })).status).toBe(503);
  expect((await terminals(a.origin, { Cookie: cookieB })).status).toBe(403);
});

test("页面与 CSP 来自 Web 产物；壳里带本机环境标记", async () => {
  const { origin } = await start();
  const page = await fetch(new URL("/computers/x", origin));
  expect(page.status).toBe(200);
  expect(page.headers.get("content-security-policy")).toBe(
    "script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  );
  expect(await page.text()).toMatch(
    /<meta name="sigo-local-environment" content="[A-Za-z0-9_-]+">/,
  );
  const script = await fetch(new URL("/assets/app.js", origin));
  expect(script.status).toBe(200);
  expect(await script.text()).toBe("console.log(1)");
  expect((await fetch(new URL("/assets/missing.js", origin))).status).toBe(404);
  // `/api/` is not a page: GET without a local owner cookie also returns 403 without falling back to the SPA shell.
  const api = await fetch(new URL("/api/terminals", origin));
  expect(api.status).toBe(403);
});

test("只监听回环地址：局域网地址连不上", async () => {
  const { hostDaemon } = await start();
  const lan = Object.values(networkInterfaces())
    .flat()
    .find((address) => address && address.family === "IPv4" && !address.internal);
  if (!lan) return;
  await expect(
    fetch(`http://${lan.address}:${hostDaemon.port}/`, { signal: AbortSignal.timeout(3000) }),
  ).rejects.toThrow("fetch failed");
});

test("local workbench URL includes a fresh token that can be exchanged once", async () => {
  const { hostDaemon, origin } = await start();
  const url = hostDaemon.localWorkbenchUrl();
  expect(url.origin).toBe(origin);
  const token = url.searchParams.get("token") ?? "";
  expect((await redeem(origin, token)).status).toBe(200);
  expect((await redeem(origin, token)).status).toBe(403);
});

test("进程内数据通道（桌面托管经 MessagePort）：本机主人 cookie 才能打开，先收到 hello；假 cookie 与停止后不打开", async () => {
  const { hostDaemon, origin, stateDirectory } = await start();
  const sent: Uint8Array[] = [];
  const transport = {
    send: (bytes: Uint8Array) => {
      sent.push(bytes);
      return 0;
    },
    drained: () => Promise.resolve(),
    close: () => undefined,
  };
  expect(hostDaemon.openLocalRecords("sigo_local=forged", transport)).toBeUndefined();
  expect(sent).toEqual([]);

  const cookie = await ownerCookie(origin, stateDirectory);
  const channel = hostDaemon.openLocalRecords(cookie, transport);
  expect(channel).toBeDefined();
  const [hello] = decodeTerminalRecords(sent[0] ?? new Uint8Array(), "down");
  expect(hello).toMatchObject({ kind: "hello", version: TERMINAL_RECORDS_VERSION });
  channel?.close();

  await hostDaemon.stop();
  expect(hostDaemon.openLocalRecords(cookie, transport)).toBeUndefined();
});
