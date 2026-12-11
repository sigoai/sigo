import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

import { issueLocalOwnerToken, readLocalCredential } from "@sigo/access/server";
import { afterEach, beforeEach, expect, test } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";

// Local workbench "link to Account" flow (SIGO-163): the Local owner invokes `/api/account/link` so Host daemon
// runs the same device-code flow as `sigo login`, and once linked the SPA shell embeds the Account's Service.
// The Account Service uses a local HTTP stub, observed solely via the local listener.

let root: string;
let assets: string;
let service: Server | undefined;
/** Requests received by the Account Service stub: path and Bearer header. */
let calls: { path: string | undefined; bearer: string | undefined }[] = [];
const running: HostDaemon[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-account-link-"));
  assets = join(root, "web");
  mkdirSync(assets, { recursive: true });
  writeFileSync(
    join(assets, "index.html"),
    "<!doctype html><html><head></head><body></body></html>",
  );
});

afterEach(async () => {
  for (const hostDaemon of running.splice(0)) await hostDaemon.stop();
  await new Promise<void>((resolve) => (service ? service.close(() => resolve()) : resolve()));
  service = undefined;
  calls = [];
  rmSync(root, { recursive: true, force: true });
});

function send(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

async function drain(request: IncomingMessage) {
  for await (const chunk of request) void chunk;
}

/** Account Service stub: returns pending on the first poll, issues a session on the second, and succeeds on EnvironmentLink registration. */
async function startFakeService() {
  let polls = 0;
  service = createServer((request, response) => {
    calls.push({ path: request.url, bearer: request.headers.authorization });
    void drain(request).then(() => {
      const origin = `http://${request.headers.host}`;
      switch (request.url) {
        case "/api/auth/device/code":
          return send(response, 200, {
            device_code: "device-code",
            user_code: "ABCD2345",
            verification_uri: `${origin}/device`,
            verification_uri_complete: `${origin}/device?user_code=ABCD2345`,
            expires_in: 600,
            interval: 1,
          });
        case "/api/auth/device/token":
          polls++;
          return polls < 2
            ? send(response, 400, { error: "authorization_pending" })
            : send(response, 200, { access_token: "session-token", token_type: "Bearer" });
        case "/api/auth/get-session":
          return send(response, 200, {
            user: { id: "account-1", name: "Ada Lovelace", email: "ada@example.test" },
            session: { expiresAt: new Date(Date.now() + 60_000).toISOString() },
          });
        case "/v1/account/environments":
          return send(response, 200, { environmentId: "environment-1" });
        case "/api/auth/sign-out":
          return send(response, 200, { success: true });
        default:
          return send(response, 404, {});
      }
    });
  });
  await new Promise<void>((resolve) => service?.listen(0, "127.0.0.1", resolve));
  const address = service.address();
  if (!address || typeof address === "string") throw new Error("Fake service has no port.");
  return `http://127.0.0.1:${address.port}`;
}

async function start() {
  const stateDirectory = join(root, "state");
  const result = await startHostDaemon({
    host: "cli",
    stateDirectory,
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
  });
  if (result.kind !== "started") throw new Error("The Host daemon failed to start.");
  running.push(result.hostDaemon);
  const origin = `http://127.0.0.1:${result.hostDaemon.port}`;
  const credential = readLocalCredential(stateDirectory);
  if (!credential) throw new Error("没有本机凭据。");
  const redeemed = await fetch(new URL("/api/local/session", origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ token: issueLocalOwnerToken(credential) }),
  });
  const cookie = (redeemed.headers.getSetCookie()[0] ?? "").split(";")[0] ?? "";
  return { origin, cookie };
}

function post(origin: string, path: string, body: unknown, cookie: string) {
  return fetch(new URL(path, origin), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(body),
  });
}

async function shell(origin: string) {
  return (await fetch(new URL("/", origin))).text();
}

test("页面发起挂账号：先给出短码，确认后挂上，SPA 壳带上账号所在的服务", async () => {
  const account = await startFakeService();
  const { origin, cookie } = await start();
  expect(await shell(origin)).not.toContain("sigo-local-service");

  const started = await post(origin, "/api/account/link", { service: account }, cookie);
  expect(started.status).toBe(200);
  expect(await started.json()).toEqual({
    linked: null,
    login: {
      state: "pending",
      service: account,
      userCode: "ABCD2345",
      verificationUri: `${account}/device?user_code=ABCD2345`,
      expiresAt: expect.any(Number),
    },
  });

  let status: unknown;
  for (let attempt = 0; attempt < 40; attempt++) {
    status = await (await post(origin, "/api/account/link/status", {}, cookie)).json();
    if ((status as { login?: { state?: string } }).login?.state !== "pending") break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  expect(status).toEqual({
    linked: { service: account, accountId: "account-1", accountName: "Ada Lovelace" },
    login: {
      state: "linked",
      service: account,
      userCode: null,
      verificationUri: null,
      expiresAt: null,
    },
  });
  expect(await shell(origin)).toContain(`<meta name="sigo-local-service" content="${account}">`);
});

test("服务地址不合法时 400；没有本机主人 cookie 时 403", async () => {
  const { origin, cookie } = await start();
  const invalid = await post(origin, "/api/account/link", { service: "ftp://nope" }, cookie);
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ error: "invalid_request" });
  const anonymous = await post(origin, "/api/account/link/status", {}, "");
  expect(anonymous.status).toBe(403);
  const idle = await post(origin, "/api/account/link/status", {}, cookie);
  expect(await idle.json()).toEqual({ linked: null, login: null });
});

test("带上调用方的账号会话挂账号（桌面）：不走设备码、不注销会话，回复时已挂上，SPA 壳带上服务", async () => {
  const account = await startFakeService();
  const { origin, cookie } = await start();

  const linked = await post(
    origin,
    "/api/account/link",
    { service: account, bearer: "desktop-session" },
    cookie,
  );
  expect(linked.status).toBe(200);
  expect(await linked.json()).toEqual({
    linked: { service: account, accountId: "account-1", accountName: "Ada Lovelace" },
    login: {
      state: "linked",
      service: account,
      userCode: null,
      verificationUri: null,
      expiresAt: null,
    },
  });
  expect(calls).toEqual([
    { path: "/api/auth/get-session", bearer: "Bearer desktop-session" },
    { path: "/v1/account/environments", bearer: "Bearer desktop-session" },
  ]);
  expect(await shell(origin)).toContain(`<meta name="sigo-local-service" content="${account}">`);
});

test("本机主人读这台电脑的环境 id 与名字；没有本机主人 cookie 时 403", async () => {
  const { origin, cookie } = await start();
  const anonymous = await post(origin, "/api/environment", {}, "");
  expect(anonymous.status).toBe(403);
  const read = await post(origin, "/api/environment", {}, cookie);
  expect(read.status).toBe(200);
  expect(await read.json()).toEqual({
    id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    name: hostname().slice(0, 64),
  });
});
