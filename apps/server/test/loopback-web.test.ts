import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { RELAY_PROTOCOL_V2 as RELAY_PROTOCOL } from "@sigo/relay/contract";
import { afterEach, describe, test } from "vitest";

import { fakeGitHub } from "./fake-github.ts";
import { CookieJar, startService, type TestService } from "./service.ts";

// Local workbench pages (SIGO-163): the Sigo service Web origin allowlist accepts loopback origins in addition to SIGO_WEB_ORIGIN
// (http://127.0.0.1 and http://localhost on any port, per RFC 8252 §7.3). All other unregistered origins remain rejected.

const WEB = "https://web.test";
const PAGE = "http://127.0.0.1:43123";
const LOOPBACK = [PAGE, "http://localhost:5173", "http://127.0.0.1"];
const REFUSED = [
  "https://evil.test",
  "http://192.168.1.20:43123",
  "http://127.0.0.1.evil.test:43123",
  "http://localhost.evil.test",
  "https://127.0.0.1:43123",
  "null",
];

function preflight(service: TestService, origin: string) {
  return service.fetch("/api/auth/get-session", {
    method: "OPTIONS",
    headers: { Origin: origin, "Access-Control-Request-Headers": "authorization" },
  });
}

/** Walk through Web sign-in in order as a browser does, returning the final landing URL (first address outside the service origin). */
async function signIn(service: TestService, github: ReturnType<typeof fakeGitHub>, query = "") {
  const jar = new CookieJar();
  const start = await service.fetch(`/v1/web/sign-in/github${query}`);
  if (start.status !== 302) return { status: start.status };
  jar.store(start);
  const authorize = new URL(start.headers.get("location") ?? "");
  const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
  callback.searchParams.set("code", github.authorize());
  callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
  let next = callback;
  for (let hop = 0; next.origin === service.origin.origin; hop++) {
    assert.ok(hop < 4, "服务域内重定向过多");
    const response = await service.fetch(next.pathname + next.search, {
      headers: { cookie: jar.header() },
    });
    assert.equal(response.status, 302);
    jar.store(response);
    next = new URL(response.headers.get("location") ?? "", service.origin);
  }
  return { status: 302, landing: next };
}

describe("回环来源允许列表", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("CORS：回环任意端口放行并回显来源，非回环未登记来源拒绝", async () => {
    service = await startService();
    for (const origin of [WEB, ...LOOPBACK]) {
      const allowed = await preflight(service, origin);
      assert.equal(allowed.status, 204, origin);
      assert.equal(allowed.headers.get("access-control-allow-origin"), origin);
      const read = await service.fetch("/api/auth/get-session", { headers: { Origin: origin } });
      assert.equal(read.headers.get("access-control-allow-origin"), origin);
    }
    for (const origin of REFUSED) {
      assert.equal((await preflight(service, origin)).status, 403, origin);
      const read = await service.fetch("/api/auth/get-session", { headers: { Origin: origin } });
      assert.equal(read.headers.get("access-control-allow-origin"), null, origin);
    }
  });

  test("登录带回环 origin 时落回该本机页面；非回环未登记的 origin 不接受", async () => {
    const github = fakeGitHub();
    service = await startService({ outbound: github.outbound });
    const local = await signIn(service, github, `?origin=${encodeURIComponent(PAGE)}`);
    assert.ok(local.landing);
    assert.equal(
      local.landing.origin + local.landing.pathname + local.landing.search,
      `${PAGE}/?service=https%3A%2F%2Fservice.test`,
    );
    const handoff = new URLSearchParams(local.landing.hash.slice(1)).get("handoff");
    assert.ok(handoff);
    // Local page exchanges the one-time token for a Bearer token: CORS header for the loopback origin is returned with the response.
    const redeemed = await service.fetch("/api/auth/one-time-token/verify", {
      method: "POST",
      headers: { Origin: PAGE, "Content-Type": "application/json" },
      body: JSON.stringify({ token: handoff }),
    });
    assert.equal(redeemed.status, 200);
    assert.equal(redeemed.headers.get("access-control-allow-origin"), PAGE);
    assert.ok(redeemed.headers.get("set-auth-token"));

    // Hosted Web's own origin still works; omitting origin falls back to SIGO_WEB_ORIGIN.
    const web = await signIn(service, github, `?origin=${encodeURIComponent(WEB)}`);
    assert.equal(web.landing?.origin, WEB);
    const plain = await signIn(service, github);
    assert.equal(plain.landing?.origin, WEB);
    for (const origin of REFUSED)
      assert.equal(
        (await service.fetch(`/v1/web/sign-in/github?origin=${encodeURIComponent(origin)}`)).status,
        400,
        origin,
      );
  });

  test("中继浏览器隧道接受回环来源，非回环未登记来源 403", async () => {
    service = await startService();
    const environmentId = randomUUID();
    const open = (origin: string) =>
      service!.dispatchRelay(`/v2/environments/${environmentId}/client`, {
        headers: {
          Upgrade: "websocket",
          "Sec-WebSocket-Protocol": `${RELAY_PROTOCOL}, not-a-jwt`,
          Origin: origin,
        },
      });
    // Account JWT is checked only after passing the origin check: loopback origins get 401 (invalid credentials), not 403.
    for (const origin of LOOPBACK) assert.equal((await open(origin)).status, 401, origin);
    for (const origin of REFUSED) assert.equal((await open(origin)).status, 403, origin);
  });
});
