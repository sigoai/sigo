import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import {
  applyEnvironmentStreamEvent,
  type EnvironmentProjectionState,
} from "../../contexts/environment/src/contract.ts";
import { LOCAL_CHANNEL_PATH, LOCAL_CHANNEL_PROTOCOL } from "../../contexts/relay/src/contract.ts";
import { cleanUp, coreRpc, startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon, runSigo, runSigoCapture } from "./host-daemon-fixture.ts";
import {
  connectProtoLoopbackDaemon,
  isProtoTestBackend,
  redeemProtoLocalOwnerCookie,
} from "./proto-backend/index.ts";

// SIGO-830: Black-box E2E tests for the Rust loopback gateway, Local workbench persistence,
// `sigo start` / `sigo open`, empty `SIGO_WEB_ASSETS` diagnostic fallback, Host/Origin defense,
// and loopback WebSocket mux (`EnvironmentService/Hello` & `EnvironmentStreamService/StreamEnvironment`).

test.setTimeout(120_000);

const hc = process.env.SIGO_TEST_HC;
const protoMode = isProtoTestBackend();

function isolatedEnv(
  root: string,
  stateName: string,
  coreSocket: string,
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: root,
    SIGO_STATE_DIR: join(root, stateName),
    HC_SOCKET: coreSocket,
    SIGO_PORT: "0",
    XDG_RUNTIME_DIR: root,
    XDG_CONFIG_HOME: root,
    XDG_STATE_HOME: root,
    XDG_DATA_HOME: root,
    XDG_CACHE_HOME: root,
    ...extra,
  };
}

function startForegroundAlias(env: NodeJS.ProcessEnv, json = false) {
  const child = spawn(compiledSigo(), ["start", ...(json ? ["--json"] : [])], {
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });
  let printed = "";
  const origin = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("sigo start timed out.")), 15_000);
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`sigo start exited early (${code}):\n${printed}`));
    });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      printed += chunk;
      const match = json
        ? /"type":"daemon_ready","origin":"(http:\/\/127\.0\.0\.1:\d+)".*\n/.exec(printed)
        : /Listening at (http:\/\/127\.0\.0\.1:\d+)\n/.exec(printed);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
  return {
    origin,
    output: () => printed,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGTERM");
        const force = setTimeout(() => child.kill("SIGKILL"), 5_000);
        try {
          await exited;
        } finally {
          clearTimeout(force);
        }
      }
    },
  };
}

function sendRawHttp(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          ...headers,
          ...(body !== undefined && { "Content-Length": String(Buffer.byteLength(body)) }),
        },
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          data += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data }));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

async function expectLocalWorkbenchReady(page: Page) {
  const sidebar = page.getByRole("navigation", { name: "Inbox and Spaces" });
  await expect(sidebar).toBeVisible({ timeout: 20_000 });
  await expect(sidebar.getByRole("button", { name: "Inbox" })).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "Spaces" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Tab bar" })).toBeVisible();
  await expect(
    sidebar.locator('[data-slot="computer-spaces"] [data-slot="status-dot"][title="Online"]'),
  ).toBeVisible();
}

test("sigo start prints the same listener line as sigo daemon run and sigo open issues fresh tokens", async () => {
  const root = mkdtempSync("/tmp/sigo-start-alias-");
  const env = isolatedEnv(root, "state", join(root, "missing-core.sock"));
  const started = startForegroundAlias(env, false);
  try {
    const origin = await started.origin;
    expect(started.output()).toContain(`Listening at ${origin}\n`);
    await expect.poll(() => started.output()).toMatch(new RegExp(`^${origin}/\\?token=\\S+$`, "m"));

    const open = runSigoCapture(env, ["open", "--print", "--json"]);
    expect(open.code).toBe(0);
    const parsed = JSON.parse(open.stdout) as { schemaVersion: number; type: string; url: string };
    expect(parsed).toMatchObject({ schemaVersion: 1, type: "open" });
    expect(new URL(parsed.url).origin).toBe(origin);
    expect(new URL(parsed.url).searchParams.get("token")).toBeTruthy();
  } finally {
    await started.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

test("empty SIGO_WEB_ASSETS serves diagnostic HTML page while CLI and terminal attach keep working", async () => {
  const root = mkdtempSync("/tmp/sigo-empty-assets-");
  const emptyAssets = join(root, "empty-web");
  mkdirSync(emptyAssets, { recursive: true });
  const core = await startCore(join(root, "core"), "diag-probe");
  const env = isolatedEnv(root, "state", core.socketPath, {
    SIGO_WEB_ASSETS: emptyAssets,
  });
  const daemon = runHostDaemon(env, 10_000, false);
  try {
    const origin = await daemon.origin;
    const response = await fetch(origin);
    expect(response.status).toBe(200);
    expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(response.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    const html = await response.text();
    expect(html).toContain('<div id="root">');
    expect(html).toContain("Local workbench assets are not installed");

    const bootJs = await fetch(new URL("/appearance-boot.js", origin));
    expect(bootJs.status).toBe(200);
    expect((await fetch(new URL("/missing.js", origin))).status).toBe(404);

    // CLI and terminal operations continue working while assets are missing.
    const status = runSigoCapture(env, ["status", "--json"]);
    expect(status.code).toBe(0);
    expect(JSON.parse(status.stdout)).toMatchObject({
      type: "status",
      holder: { host: "cli", pid: daemon.pid },
    });

    // `sigo terminal attach` requires a TTY on stdin and still routes cleanly; when real core is
    // available, `sigo terminal send` delivers bytes to the live PTY probe while assets are missing.
    const attachUsage = runSigoCapture(env, ["terminal", "attach", "--json"]);
    expect(attachUsage.code).toBe(2);
    expect(JSON.parse(attachUsage.stdout)).toMatchObject({
      type: "error",
      error: { code: "usage" },
    });

    if (hc) {
      const sent = runSigo(env, "terminal", "send", "t7", "Z");
      expect(sent.code, sent.output).toBe(0);
      await expect.poll(async () => (await core.probe()).keys).toBe("5a");
    }
  } finally {
    await cleanUp(
      () => daemon.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("loopback gateway enforces Host, Origin, pageOrigins, COOP/COEP, single-use tokens, and streams live Protobuf Environment deltas", async () => {
  test.skip(!protoMode, "Runs in Browser/Proto lane against the Rust loopback gateway.");
  const root = mkdtempSync("/tmp/sigo-gw-contract-");
  const customAssets = join(root, "assets");
  mkdirSync(customAssets, { recursive: true });
  writeFileSync(
    join(customAssets, "index.html"),
    '<!doctype html><html><head><title>Custom</title></head><body><div id="root"></div></body></html>',
  );
  writeFileSync(
    join(customAssets, "_headers"),
    "/*\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n  Content-Security-Policy: script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'\n  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Embedder-Policy: require-corp\n  Cross-Origin-Resource-Policy: same-origin\n",
  );

  const core = await startCore(join(root, "core"), "gw-probe");
  const stateDir = join(root, "state");
  const allowedPageOrigin = "http://127.0.0.1:5173";
  const env = isolatedEnv(root, "state", core.socketPath, {
    SIGO_WEB_ASSETS: customAssets,
    SIGO_PAGE_ORIGINS: allowedPageOrigin,
  });
  const daemon = runHostDaemon(env, 10_000, false);
  try {
    const origin = await daemon.origin;
    const port = Number(new URL(origin).port);

    // 1. Host / Origin rejection (DNS rebinding & cross-site POST / WS).
    const badHost = await sendRawHttp(port, "GET", "/", { Host: `evil.example:${port}` });
    expect(badHost.status).toBe(403);
    expect(JSON.parse(badHost.body)).toEqual({ error: "wrong_host" });

    const badOrigin = await sendRawHttp(
      port,
      "POST",
      "/api/local/session",
      {
        Host: `127.0.0.1:${port}`,
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      JSON.stringify({ token: "nope" }),
    );
    expect(badOrigin.status).toBe(403);
    expect(JSON.parse(badOrigin.body)).toEqual({ error: "wrong_origin" });

    // Allowed loopback pageOrigin passes Origin validation (reaches token check -> 403 invalid_token).
    const allowedOriginReply = await sendRawHttp(
      port,
      "POST",
      "/api/local/session",
      {
        Host: `127.0.0.1:${port}`,
        Origin: allowedPageOrigin,
        "Content-Type": "application/json",
      },
      JSON.stringify({ token: "nope" }),
    );
    expect(allowedOriginReply.status).toBe(403);
    expect(JSON.parse(allowedOriginReply.body)).toEqual({ error: "invalid_token" });

    // 2. SPA shell carries sigo-local-environment meta + Cross-Origin Isolation headers.
    const pageResp = await fetch(new URL("/computers/any", origin));
    expect(pageResp.status).toBe(200);
    expect(pageResp.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(pageResp.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
    expect(pageResp.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(await pageResp.text()).toMatch(
      /<meta name="sigo-local-environment" content="[A-Za-z0-9_-]+">/,
    );

    // 3. Cross-origin WebSocket upgrade to /api/channel/local is rejected with 403.
    const cookie = await redeemProtoLocalOwnerCookie(stateDir, origin);
    const badWs = await sendRawHttp(port, "GET", LOCAL_CHANNEL_PATH, {
      Host: `127.0.0.1:${port}`,
      Origin: "https://evil.example",
      Cookie: cookie,
      Upgrade: "websocket",
      Connection: "Upgrade",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      "Sec-WebSocket-Protocol": LOCAL_CHANNEL_PROTOCOL,
    });
    expect(badWs.status).toBe(403);

    // 4. Authenticated loopback WS mux runs Hello & live StreamEnvironment snapshot + delta.
    const client = await connectProtoLoopbackDaemon(origin, cookie);
    try {
      const hello = await client.hello({ features: ["terminal-records-v7"] });
      expect(hello.protocolVersion).toBe(1);
      expect(hello.features).toEqual(["terminal-records-v7"]);

      const streamAbort = new AbortController();
      const iterator = client.streamEnvironment(streamAbort.signal)[Symbol.asyncIterator]();
      const first = await iterator.next();
      expect(first.done).toBe(false);
      let state: EnvironmentProjectionState | undefined = applyEnvironmentStreamEvent(
        undefined,
        first.value!,
      ).state;
      expect(state?.localCore.state).toBe("connected");
      const coreId = state?.directory.cores[0]?.coreId;
      expect(coreId).toBeTruthy();
      expect(state?.directory.cores[0]?.terminals).toContainEqual(
        expect.objectContaining({ address: "t7", state: "live" }),
      );

      // Kill a dynamically spawned terminal on real core or fixture and verify StreamEnvironment delta.
      const runResult = await coreRpc(core.socketPath, "terminal.run", {
        command: "sleep 60",
        name: "delta-test",
      });
      if (!runResult.error && runResult.result && typeof runResult.result === "object") {
        const created = (runResult.result as { address?: string }).address;
        if (created) {
          const deadline = Date.now() + 10_000;
          while (
            Date.now() < deadline &&
            !state?.directory.cores
              .find((c) => c.coreId === coreId)
              ?.terminals.some((t) => t.address === created && t.state === "live")
          ) {
            const next = await iterator.next();
            if (next.done) break;
            state = applyEnvironmentStreamEvent(state, next.value).state;
          }
          expect(state?.directory.cores.find((c) => c.coreId === coreId)?.terminals).toContainEqual(
            expect.objectContaining({ address: created, state: "live" }),
          );
          await coreRpc(core.socketPath, "terminal.kill", { terminal: created });
        }
      }
      streamAbort.abort();
    } finally {
      client.close();
    }
  } finally {
    await cleanUp(
      () => daemon.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("Browser lane: Local workbench loads over Rust proto mux, stays signed in after restart, and re-auths after key rotation", async ({
  page,
}) => {
  test.skip(
    !protoMode,
    "Runs in Browser/Proto lane with VITE_SIGO_DAEMON_PROTOCOL=proto web build.",
  );
  const root = mkdtempSync("/tmp/sigo-browser-lane-");
  const core = await startCore(join(root, "core"), "browser-lane-probe");
  const env = isolatedEnv(root, "state", core.socketPath);
  let daemon = runHostDaemon(env, 10_000, false);
  try {
    const origin1 = await daemon.origin;
    const open1 = runSigoCapture(env, ["open", "--print", "--json"]);
    expect(open1.code).toBe(0);
    const firstUrl = new URL((JSON.parse(open1.stdout) as { url: string }).url);
    expect(firstUrl.origin).toBe(origin1);

    await page.goto(firstUrl.href);
    await expectLocalWorkbenchReady(page);
    // Token stripped from address bar; crossOriginIsolated active for SharedArrayBuffer.
    expect(new URL(page.url()).searchParams.has("token")).toBe(false);
    expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);
    const workbenchPath = new URL(page.url()).pathname;

    // Single-use token replay in a fresh context shows Reopen local workbench.
    const replayContext = await page.context().browser()!.newContext();
    try {
      const replayPage = await replayContext.newPage();
      await replayPage.goto(firstUrl.href);
      await expect(replayPage.getByRole("heading", { name: "Reopen local workbench" })).toBeVisible(
        { timeout: 20_000 },
      );
    } finally {
      await replayContext.close();
    }

    // Restart Rust daemon with the same state dir (persisted local-owner.key): browser stays signed in!
    await daemon.stop();
    daemon = runHostDaemon(env, 10_000, false);
    const origin2 = await daemon.origin;
    await page.goto(new URL(workbenchPath, origin2).href);
    await expectLocalWorkbenchReady(page);
    await expect(page.getByRole("heading", { name: "Reopen local workbench" })).toHaveCount(0);

    // Deleting local-owner.key rotates secret -> old cookie invalidated -> Reopen local workbench!
    await daemon.stop();
    rmSync(join(env.SIGO_STATE_DIR!, "local-owner.key"), { force: true });
    daemon = runHostDaemon(env, 10_000, false);
    const origin3 = await daemon.origin;
    await page.goto(new URL(workbenchPath, origin3).href);
    await expect(page.getByRole("heading", { name: "Reopen local workbench" })).toBeVisible({
      timeout: 20_000,
    });

    // `sigo open --print` issues a fresh single-use URL that restores access.
    const open2 = runSigoCapture(env, ["open", "--print"]);
    expect(open2.code).toBe(0);
    const freshHref = /^(http:\/\/127\.0\.0\.1:\d+\/\?token=\S+)$/m.exec(open2.output)?.[1];
    expect(freshHref).toBeDefined();
    await page.goto(freshHref!);
    await expectLocalWorkbenchReady(page);
  } finally {
    await cleanUp(
      () => daemon.stop(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
