import assert from "node:assert/strict";
import { sign } from "node:crypto";

import { RELAY_PREVIEW_REQUEST, RELAY_PREVIEW_RESPONSE } from "@sigo/cloud-environments/contract";
import { RELAY_PROTOCOL_V2 } from "@sigo/relay/contract";
import { afterEach, describe, expect, test } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { createEnvironment, link } from "./environments.ts";
import { startService, type TestService } from "./service.ts";

const SESSION_ID = "aabbccddeeff001122334455";
const OTHER_SESSION_ID = "ffeeddccbbaa554433221100";
const SESSION_COOKIE = `sigo_preview_${SESSION_ID}=secret_val-1`;
const SANDBOX_CSP =
  "sandbox allow-scripts allow-forms allow-popups allow-downloads; frame-ancestors 'none'";

interface HostRequest {
  readonly requestId: string;
  readonly path: string;
  readonly cookie?: string;
}

interface HostResponse {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body?: string;
}

/** What `process_redeem` in `crates/sigo-daemon/src/live_preview.rs` sends for a valid grant. */
const HOST_REDEEM: HostResponse = {
  status: 302,
  headers: {
    Location: `/preview/app/${SESSION_ID}/pay?tab=remote`,
    "Set-Cookie": `${SESSION_COOKIE}; HttpOnly; SameSite=Lax; Path=/preview/app/${SESSION_ID}/`,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  },
};

describe("Relay Live Preview proxy in front of an untrusted host", () => {
  let service: TestService | undefined;

  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  /** Links a Host that answers previews or disconnects after receiving a batch. */
  async function startHost(disconnectAfter = 0) {
    const started = await startService();
    service = started;
    const account = await createTestAccount(await started.d1());
    const env = createEnvironment();
    assert.equal((await link(started, account, env, "untrusted-preview")).status, 200);
    const upgrade = await started.dispatchRelay(
      `/v2/environments/${env.id}/host?key=${encodeURIComponent(env.publicKey)}`,
      {
        headers: {
          Upgrade: "websocket",
          "Sec-WebSocket-Protocol": RELAY_PROTOCOL_V2,
          Origin: started.webOrigin,
        },
      },
    );
    const socket = upgrade.webSocket;
    assert.ok(socket);

    const requests: HostRequest[] = [];
    let answer: HostResponse = HOST_REDEEM;
    const ready = new Promise<void>((resolve) => {
      socket.addEventListener("message", (event) => {
        const text = typeof event.data === "string" ? event.data : "";
        if (text.startsWith("challenge ")) {
          const nonce = text.slice("challenge ".length);
          const proof = sign("sha256", Buffer.from(`Sigo relay v2 host\0${env.id}\0${nonce}`), {
            key: env.signingKey,
            dsaEncoding: "ieee-p1363",
          }).toString("base64url");
          socket.send(`proof ${proof}`);
        } else if (text === "ready") {
          resolve();
        } else if (text.startsWith(RELAY_PREVIEW_REQUEST)) {
          const request = JSON.parse(text.slice(RELAY_PREVIEW_REQUEST.length)) as HostRequest;
          requests.push(request);
          if (disconnectAfter > 0) {
            if (requests.length === disconnectAfter) socket.close(1000, "Host disconnected");
            return;
          }
          socket.send(
            RELAY_PREVIEW_RESPONSE +
              JSON.stringify({
                requestId: request.requestId,
                status: answer.status,
                headers: answer.headers ?? {},
                bodyBase64: Buffer.from(answer.body ?? "").toString("base64"),
              }),
          );
        }
      });
    });
    socket.accept();
    await ready;

    const base = `/v1/environments/${env.id}/preview`;
    return {
      base,
      requests,
      async get(
        path: string,
        response: HostResponse,
        init?: Parameters<TestService["relayFetch"]>[1],
      ) {
        answer = response;
        return started.relayFetch(`${base}${path}`, init);
      },
    };
  }

  function assertSandboxed(response: Response) {
    assert.equal(response.headers.get("content-security-policy"), SANDBOX_CSP);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  }

  async function assertRelayError(response: Response, status: number, error: string) {
    assert.equal(response.status, status);
    assertSandboxed(response);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(response.headers.get("location"), null);
    assert.deepEqual(await response.json(), { error });
  }

  test("settles all pending previews when their Host disconnects", async () => {
    const host = await startHost(2);
    const pending = Promise.all(
      ["index.html", "app.js"].map((path) => host.get(`/app/${SESSION_ID}/${path}`, HOST_REDEEM)),
    );
    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await expect.poll(() => settled, { timeout: 4_000 }).toBe(true);
    const responses = await pending;
    assert.equal(host.requests.length, 2);
    for (const response of responses) await assertRelayError(response, 503, "environment_offline");
  });

  test("redeem passes the real host redirect with the sandbox CSP and a rebuilt cookie", async () => {
    const host = await startHost();
    const response = await host.get("/redeem?grant=tok_1234567890123456", {
      ...HOST_REDEEM,
      headers: {
        ...HOST_REDEEM.headers,
        "Content-Type": "text/javascript",
        "Service-Worker-Allowed": "/",
        "Clear-Site-Data": '"*"',
        "X-Sigo-Live-Preview": "authenticated",
      },
    });
    assert.equal(response.status, 302);
    assertSandboxed(response);
    assert.equal(response.headers.get("location"), `${host.base}/app/${SESSION_ID}/pay?tab=remote`);
    assert.equal(
      response.headers.get("set-cookie"),
      `${SESSION_COOKIE}; HttpOnly; SameSite=Lax; Path=${host.base}/app/${SESSION_ID}/; Secure`,
    );
    assert.equal(response.headers.get("content-type"), null);
    assert.equal(response.headers.get("service-worker-allowed"), null);
    assert.equal(response.headers.get("clear-site-data"), null);
    assert.equal(response.headers.get("x-sigo-live-preview"), null);
  });

  test("redeem drops or rebuilds host cookies so none reaches another name, path or domain", async () => {
    const host = await startHost();
    const redeemWithCookie = async (cookie: string) => {
      const response = await host.get("/redeem?grant=tok_1234567890123456", {
        status: 302,
        headers: { Location: `/preview/app/${SESSION_ID}/`, "set-cookie": cookie },
      });
      assert.equal(response.status, 302);
      return response.headers.get("set-cookie");
    };

    assert.equal(
      await redeemWithCookie(
        `${SESSION_COOKIE}; Domain=sigo.sh; Path=/; Max-Age=99; SameSite=None`,
      ),
      `${SESSION_COOKIE}; HttpOnly; SameSite=Lax; Path=${host.base}/app/${SESSION_ID}/; Secure`,
    );
    for (const foreign of [
      "__Secure-better-auth.session_token=planted; Domain=sigo.sh; Path=/; Secure",
      `sigo_preview_${OTHER_SESSION_ID}=v; Path=/preview/app/${OTHER_SESSION_ID}/`,
      `sigo_preview_${SESSION_ID}=v, other=planted; Path=/`,
      `x${SESSION_COOKIE}`,
    ]) {
      assert.equal(await redeemWithCookie(foreign), null, foreign);
    }
  });

  test("redeem refuses anything but an empty 302 into the preview session", async () => {
    const host = await startHost();
    const invalid: HostResponse[] = [
      { status: 200, headers: { "Content-Type": "text/javascript" }, body: "self.x = 1" },
      { ...HOST_REDEEM, body: "<script>1</script>" },
      { ...HOST_REDEEM, status: 307 },
      { status: 302 },
      ...[
        "https://evil.example/",
        "//evil.example/",
        "/api/auth/sign-out",
        "/preview/redeem?grant=again",
        "/preview/app/not-a-session/",
        `/preview/app/${SESSION_ID}`,
        `/preview/app/${SESSION_ID}/../../../../../../api/auth/sign-out`,
        `/preview/app/${SESSION_ID}/%2e%2e/${OTHER_SESSION_ID}/`,
        `/preview/app/${SESSION_ID}/..\\..\\redeem`,
      ].map((location) => ({ status: 302, headers: { Location: location } })),
    ];
    for (const response of invalid) {
      await assertRelayError(
        await host.get("/redeem?grant=tok_1234567890123456", response),
        502,
        "invalid_preview_response",
      );
    }
    assert.equal(host.requests.length, invalid.length);
  });

  test("redeem reports a refused grant with the Relay's own JSON", async () => {
    const host = await startHost();
    await assertRelayError(
      await host.get("/redeem?grant=tok_1234567890123456", {
        status: 403,
        headers: { "Content-Type": "text/html", "Set-Cookie": "planted=1; Domain=sigo.sh" },
        body: "<script>1</script>",
      }),
      403,
      "preview_grant_invalid",
    );
    assert.equal(host.requests.length, 1);
  });

  test("app responses keep content headers and redirects and lose every other host header", async () => {
    const host = await startHost();
    const page = await host.get(`/app/${SESSION_ID}/pay`, {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "Content-Language": "en",
        "Content-Disposition": "inline",
        "X-Sigo-Live-Preview": "authenticated",
        "Content-Security-Policy": "default-src *",
        "Service-Worker-Allowed": "/",
        "Clear-Site-Data": '"*"',
        "Access-Control-Allow-Origin": "*",
        "Set-Cookie": `${SESSION_COOKIE}; Domain=sigo.sh; Path=/`,
      },
      body: "<h1>Preview</h1>",
    });
    assert.equal(page.status, 200);
    assertSandboxed(page);
    assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
    assert.equal(page.headers.get("content-language"), "en");
    assert.equal(page.headers.get("content-disposition"), "inline");
    // Desktop shows only pages that carry this marker.
    assert.equal(page.headers.get("x-sigo-live-preview"), "authenticated");
    for (const dropped of [
      "service-worker-allowed",
      "clear-site-data",
      "access-control-allow-origin",
      "set-cookie",
    ]) {
      assert.equal(page.headers.get(dropped), null, dropped);
    }
    assert.equal(await page.text(), "<h1>Preview</h1>");

    const redirect = async (location: string) => {
      const response = await host.get(`/app/${SESSION_ID}/pay`, {
        status: 302,
        headers: { Location: location },
      });
      assert.equal(response.status, 302);
      assertSandboxed(response);
      return response.headers.get("location");
    };
    assert.equal(await redirect("next?step=2"), "next?step=2");
    assert.equal(
      await redirect(`/preview/app/${SESSION_ID}/next`),
      `${host.base}/app/${SESSION_ID}/next`,
    );

    const empty = await host.get(`/app/${SESSION_ID}/ping`, { status: 204 });
    assert.equal(empty.status, 204);
    assertSandboxed(empty);
  });

  test("the host never receives a service-worker script request or a cookie that is not its own", async () => {
    const host = await startHost();
    await assertRelayError(
      await host.get(
        `/app/${SESSION_ID}/sw.js`,
        { status: 200, headers: { "Content-Type": "text/javascript" }, body: "1" },
        { headers: { "Service-Worker": "script" } },
      ),
      403,
      "service_worker_not_allowed",
    );
    assert.equal(host.requests.length, 0);

    const cookies = `__Secure-better-auth.session_token=account; ${SESSION_COOKIE}; sigo_preview_${OTHER_SESSION_ID}=other`;
    await host.get(
      `/app/${SESSION_ID}/pay`,
      { status: 200, body: "ok" },
      { headers: { Cookie: cookies } },
    );
    await host.get("/redeem?grant=tok_1234567890123456", HOST_REDEEM, {
      headers: { Cookie: cookies },
    });
    assert.deepEqual(
      host.requests.map(({ path, cookie }) => ({ path, cookie })),
      [
        { path: `/preview/app/${SESSION_ID}/pay`, cookie: SESSION_COOKIE },
        { path: "/preview/redeem?grant=tok_1234567890123456", cookie: undefined },
      ],
    );
  });
});
