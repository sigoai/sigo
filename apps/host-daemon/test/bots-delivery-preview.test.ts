import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  answerDecisionCard,
  createBot,
  createBotTask,
  getBot,
  getProofDiff,
  listDeliveryProofs,
  openLivePreview,
  submitDeliveryProof,
  wakeLivePreview,
  type BotApiTransport,
} from "@sigo/bots/client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { startHostDaemon, type HostDaemon } from "../src/daemon.ts";

let root: string;
let assets: string;
const running: HostDaemon[] = [];
const upstreamServers: Server[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sigo-bot-delivery-api-"));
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
  for (const server of upstreamServers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  rmSync(root, { recursive: true, force: true });
});

async function startUpstreamPreviewServer(): Promise<string> {
  const server = createServer((req, res) => {
    if (req.url === "/pay") {
      // Deliberately return hostile security headers to verify Host daemon strips and overwrites them!
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=86400",
        "Referrer-Policy": "unsafe-url",
        "X-Content-Type-Options": "invalid",
        "Content-Security-Policy": "default-src * 'unsafe-inline'",
        "Set-Cookie": "evil_upstream=1; Path=/",
      });
      res.end("<!doctype html><html><body><h1>Live Preview Pay 41</h1></body></html>");
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(`upstream:${req.url ?? "/"}`);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  upstreamServers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing upstream address");
  return `http://127.0.0.1:${address.port}/pay`;
}

async function startTestHostDaemon() {
  const stateDirectory = join(root, "state");
  const started = await startHostDaemon({
    host: "cli",
    stateDirectory,
    coreSockets: [join(root, "missing-core.sock")],
    port: 0,
    webAssets: assets,
  });
  if (started.kind !== "started") throw new Error("Host daemon failed to start.");
  running.push(started.hostDaemon);

  const launchUrl = started.hostDaemon.localWorkbenchUrl();
  const origin = launchUrl.origin;
  const token = launchUrl.searchParams.get("token");
  if (!token) throw new Error("Missing launch token.");

  const exchange = await fetch(`${origin}/api/local/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ token }),
  });
  expect(exchange.status).toBe(200);
  const cookie = exchange.headers.get("set-cookie")?.split(";")[0] ?? "";

  const transport: BotApiTransport = {
    async postJson(path, body, signal) {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${await response.text()}`);
      }
      return response.json();
    },
    openStream(path, body, signal) {
      return fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
        body: JSON.stringify(body),
        ...(signal && { signal }),
      });
    },
  };

  return { hostDaemon: started.hostDaemon, origin, transport };
}

describe("Host daemon Delivery evidence API & authenticated Live Preview proxy (SIGO-373)", () => {
  test("persists Proof, serves read-only diffs, enforces authenticated one-time Live Preview grants across all 3 states, and settles merge approvals", async () => {
    const upstreamUrl = await startUpstreamPreviewServer();
    const { origin, transport } = await startTestHostDaemon();

    const { bot } = await createBot(transport, {
      name: "Iris",
      preset: "issue-to-pr",
      avatar: { seed: 1, tone: 1 },
    });
    const { task } = await createBotTask(transport, {
      botId: bot.id,
      title: "Safari pay button unresponsive to clicks",
      acceptanceCriteria: ["Safari 17 click opens modal", "VoiceOver reads button state"],
      startSession: false,
    });

    // 1. Not previewable state returns explicit reason and refuses grant.
    const unpreviewable = await submitDeliveryProof(transport, {
      botId: bot.id,
      taskId: task.id,
      summary: ["Updated build script"],
      checks: ["CI passed"],
      preview: {
        state: "unavailable",
        note: "This change only touches build scripts; no runnable web service",
      },
      files: [
        {
          path: "scripts/build.mjs",
          status: "modified",
          add: 4,
          del: 1,
          diff: "@@ -1 +1,4 @@\n-old\n+new",
        },
      ],
    });
    const unpreviewRes = await openLivePreview(transport, {
      botId: bot.id,
      proofId: unpreviewable.proof.id,
    });
    expect(unpreviewRes).toEqual({
      ok: false,
      reason: "not_previewable",
      note: "This change only touches build scripts; no runnable web service",
    });

    // 2. Hibernated (asleep) state requires explicit wake, then wakes -> ready and issues a one-time grant!
    const asleepDelivery = await submitDeliveryProof(transport, {
      botId: bot.id,
      taskId: task.id,
      summary: [
        "Trigger on pointerup instead of click",
        "Add keyboard Enter/Space support",
        "Add Safari and Chrome e2e tests",
      ],
      criteria: [
        { id: "ac_1", text: "Safari 17 click opens modal", status: "verified", note: "e2e" },
        {
          id: "ac_2",
          text: "VoiceOver reads button state",
          status: "pending",
          note: "needs check",
        },
      ],
      checks: ["Unit tests 412 passed", "e2e 18 passed", "CI passed"],
      media: [
        {
          id: "shot_1",
          kind: "screenshot",
          label: "Safari · pay page",
          mimeType: "image/png",
          dataUrl: "data:image/png;base64,iVBORw0KGgo=",
        },
      ],
      preview: {
        state: "asleep",
        title: "Live preview · pay-41",
        note: "Cloud environment idle for 30 min; wakes in about 5 s",
        targetUrl: upstreamUrl,
        environmentKind: "cloud",
        wakeEstimateSeconds: 5,
      },
      files: [
        {
          path: "src/pay/pay-button.tsx",
          status: "modified",
          add: 38,
          del: 12,
          diff: "@@ -10,2 +10,2 @@\n-onClick={handlePay}\n+onPointerUp={handlePay}",
        },
      ],
      prLabel: "PR #10812",
    });

    // Reverse-chronological proofs list + read-only diff API
    const proofsRes = await listDeliveryProofs(transport, bot.id);
    expect(proofsRes.proofs.map((p) => p.id)).toEqual([
      asleepDelivery.proof.id,
      unpreviewable.proof.id,
    ]);

    const diffRes = await getProofDiff(transport, {
      botId: bot.id,
      proofId: asleepDelivery.proof.id,
      filePath: "src/pay/pay-button.tsx",
    });
    expect(diffRes.files).toHaveLength(1);
    expect(diffRes.files[0]?.diff).toContain("+onPointerUp={handlePay}");

    // Opening asleep preview without wake returns `asleep`.
    const asleepRes = await openLivePreview(transport, {
      botId: bot.id,
      proofId: asleepDelivery.proof.id,
    });
    expect(asleepRes).toMatchObject({ ok: false, reason: "asleep" });

    // Waking preview transitions state to `ready` and issues one-time grant bound to dedicated isolated loopback origin.
    const wokenRes = await wakeLivePreview(transport, bot.id, asleepDelivery.proof.id);
    expect(wokenRes.ok).toBe(true);
    if (!wokenRes.ok) throw new Error("Expected woken preview grant");
    expect(wokenRes.state).toBe("ready");
    const previewOrigin = wokenRes.previewOrigin;
    expect(previewOrigin).toBeTruthy();
    expect(previewOrigin).not.toBe(origin);

    // Host daemon's main workbench origin MUST bounce /preview/redeem to the isolated preview origin without setting cookies,
    // and MUST refuse /preview/app/* directly with 403!
    const bounceRes = await fetch(`${origin}${wokenRes.redeemPath}`, { redirect: "manual" });
    expect(bounceRes.status).toBe(302);
    expect(bounceRes.headers.get("set-cookie")).toBeNull();
    expect(bounceRes.headers.get("location")).toBe(`${previewOrigin}${wokenRes.redeemPath}`);

    const mainOriginAppRes = await fetch(`${origin}/preview/app/0123456789abcdef01234567/pay`);
    expect(mainOriginAppRes.status).toBe(403);

    // Verify forged / missing grant is rejected on isolated origin (403, zero unauthenticated access).
    const badRedeem = await fetch(`${previewOrigin}/preview/redeem?grant=forged-token`, {
      redirect: "manual",
    });
    expect(badRedeem.status).toBe(403);

    // Redeem one-time grant on isolated origin -> 302 redirect to /preview/app/<sessionId>/pay with HttpOnly session cookie.
    const redeemRes = await fetch(`${previewOrigin}${wokenRes.redeemPath}`, { redirect: "manual" });
    expect(redeemRes.status).toBe(302);
    const location = redeemRes.headers.get("location");
    const previewCookie = redeemRes.headers.get("set-cookie")?.split(";")[0];
    expect(location).toMatch(/^\/preview\/app\/[^/]+\/pay$/);
    expect(previewCookie).toMatch(/^sigo_preview_/);

    // Replaying the same one-time grant fails closed (403)!
    const replayRes = await fetch(`${previewOrigin}${wokenRes.redeemPath}`, { redirect: "manual" });
    expect(replayRes.status).toBe(403);

    // Hitting the proxied preview URL WITHOUT the session cookie fails closed (401)!
    const unauthPreview = await fetch(`${previewOrigin}${location}`);
    expect(unauthPreview.status).toBe(401);

    // Hitting the proxied preview URL WITH the authenticated cookie serves the upstream page
    // AND enforces strict security headers that upstream can NEVER overwrite!
    const authPreview = await fetch(`${previewOrigin}${location}`, {
      headers: { Cookie: previewCookie! },
    });
    expect(authPreview.status).toBe(200);
    expect(authPreview.headers.get("x-sigo-live-preview")).toBe("authenticated");
    expect(authPreview.headers.get("cache-control")).toBe("no-store");
    expect(authPreview.headers.get("referrer-policy")).toBe("no-referrer");
    expect(authPreview.headers.get("x-content-type-options")).toBe("nosniff");
    expect(authPreview.headers.get("content-security-policy")).toContain("sandbox");
    expect(authPreview.headers.get("set-cookie")).toBeNull();
    expect(await authPreview.text()).toContain("Live Preview Pay 41");

    // 3. Reject non-loopback preview target URLs (fail-closed SSRF protection).
    const evilProof = await submitDeliveryProof(transport, {
      botId: bot.id,
      taskId: task.id,
      summary: ["Attempt external URL"],
      preview: {
        state: "ready",
        title: "External",
        targetUrl: "https://example.com/secret",
      },
    });
    const evilOpen = await openLivePreview(transport, {
      botId: bot.id,
      proofId: evilProof.proof.id,
    });
    expect(evilOpen).toMatchObject({ ok: false, reason: "invalid_target" });

    // 4. Approve merge settles via CAS across devices and marks task done!
    const approved = await answerDecisionCard(transport, {
      botId: bot.id,
      cardId: evilProof.card.id,
      expectedVersion: evilProof.card.version,
      answer: { decision: "approve_merge" },
      deviceLabel: "iPhone",
    });
    expect(approved.ok).toBe(true);
    const botDetail = await getBot(transport, bot.id);
    expect(botDetail.tasks.find((t) => t.id === task.id)?.status).toBe("done");
    expect(botDetail.proofs.length).toBe(3);
  });
});
