import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createDevice, environmentRequest } from "./environment-client.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";

// SIGO-866 black-box verification (Matrix Section 8 gap):
// A remote Trusted device accesses a linked Host daemon exclusively via Relay (Noise NK + Relay
// `preview:req ` / `preview:res ` control frames), submits a Delivery Proof with an asleep Live
// Preview, wakes it over the encrypted Relay channel, and loads the authenticated Live Preview
// page in a remote browser tab exclusively through the Relay origin with ZERO loopback traffic to
// the Host daemon or upstream preview port.

async function startUpstreamPreview(): Promise<{ server: Server; url: string; origin: string }> {
  const server = createServer((req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      // Attempt to override security headers; Host daemon + Relay MUST strip and enforce Sigo headers.
      "Cache-Control": "public, max-age=3600",
      "Content-Security-Policy": "default-src *",
      "Set-Cookie": "upstream_evil=1; Path=/",
    });
    res.end(
      `<!doctype html><html><head><title>Remote Preview</title></head><body><main><h1>Remote Relay Live Preview</h1><p>Path: ${req.url ?? "/"}</p></main></body></html>`,
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing upstream preview port");
  const origin = `http://127.0.0.1:${addr.port}`;
  return { server, origin, url: `${origin}/pay?tab=remote` };
}

test.describe("Remote Trusted device Live Preview over Relay (SIGO-866)", () => {
  test.setTimeout(120_000);

  test("Trusted device wakes and loads Bot Live Preview exclusively via Relay without loopback", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sigo-relay-preview-");
    const upstream = await startUpstreamPreview();
    let linked: LinkedEnvironment | undefined;
    const remoteContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });

    try {
      linked = await startLinkedEnvironment({
        browser,
        root,
        coreSocket: join(root, "missing-core.sock"),
      });

      const daemonLoopbackOrigin = await linked.hostDaemon.origin;
      const relayOrigin = linked.target.relay.origin;
      const environmentId = linked.target.environmentId;

      // Enroll a remote Trusted device over Relay Noise NK (no loopback).
      const device = await createDevice();
      const session = await linked.trust(device, { name: "Remote Laptop", kind: "computer" });

      try {
        // 1. Create Bot, Task, and Delivery Proof over Relay.
        const createBotRes = await environmentRequest(
          linked.target,
          "/api/bots/create",
          {
            name: "RelayProofBot",
            preset: "issue-to-pr",
            avatar: { seed: 2, tone: 2 },
          },
          session,
        );
        expect(createBotRes.status).toBe(200);
        const botId = (createBotRes.body as { bot: { id: string } }).bot.id;

        const createTaskRes = await environmentRequest(
          linked.target,
          "/api/bots/tasks/create",
          {
            botId,
            title: "Verify remote preview over Relay",
            startSession: false,
          },
          session,
        );
        expect(createTaskRes.status).toBe(200);
        const taskId = (createTaskRes.body as { task: { id: string } }).task.id;

        const submitRes = await environmentRequest(
          linked.target,
          "/api/bots/delivery/submit",
          {
            botId,
            taskId,
            summary: ["Serve pay preview for remote review"],
            checks: ["Tests passed"],
            preview: {
              state: "asleep",
              title: "Live preview · remote-pay",
              note: "Idle; wake to preview",
              targetUrl: upstream.url,
              environmentKind: "cloud",
              wakeEstimateSeconds: 5,
            },
            files: [
              {
                path: "src/pay.tsx",
                status: "modified",
                add: 8,
                del: 2,
                diff: "@@ -1 +1 @@\n-old\n+new",
              },
            ],
          },
          session,
        );
        expect(submitRes.status).toBe(200);
        const proofId = (submitRes.body as { proof: { id: string } }).proof.id;

        // Verify proofs list & view-only diff routes work over Relay.
        const listProofsRes = await environmentRequest(
          linked.target,
          "/api/bots/proofs",
          { botId, taskId },
          session,
        );
        expect(listProofsRes.status).toBe(200);
        expect((listProofsRes.body as { proofs: { id: string }[] }).proofs[0]?.id).toBe(proofId);

        const diffRes = await environmentRequest(
          linked.target,
          "/api/bots/proofs/diff",
          { botId, proofId, filePath: "src/pay.tsx" },
          session,
        );
        expect(diffRes.status).toBe(200);
        expect((diffRes.body as { files: { path: string }[] }).files).toHaveLength(1);

        // 2. Open asleep preview without wake -> returns asleep; wake -> issues single-use grant.
        const asleepRes = await environmentRequest(
          linked.target,
          "/api/bots/preview/open",
          { botId, proofId, wake: false },
          session,
        );
        expect(asleepRes.status).toBe(200);
        expect((asleepRes.body as { ok: boolean; reason?: string }).ok).toBe(false);
        expect((asleepRes.body as { reason?: string }).reason).toBe("asleep");

        const wakeRes = await environmentRequest(
          linked.target,
          "/api/bots/preview/wake",
          { botId, proofId },
          session,
        );
        expect(wakeRes.status).toBe(200);
        const grant = wakeRes.body as {
          ok: true;
          redeemPath: string;
          previewOrigin?: string;
          grantToken: string;
        };
        expect(grant.ok).toBe(true);
        expect(grant.redeemPath).toMatch(/^\/preview\/redeem\?grant=/);

        // 3. Load Live Preview in remote browser strictly via Relay origin; record EVERY requested origin
        //    to prove ZERO requests touch the Host daemon loopback origin or upstream preview origin.
        const relayRedeemUrl = `${relayOrigin}/v1/environments/${environmentId}${grant.redeemPath}`;
        const requestedOrigins: string[] = [];
        const previewResponses: { url: string; status: number; headers: Record<string, string> }[] =
          [];

        const previewPage = await remoteContext.newPage();
        previewPage.on("request", (req) => {
          requestedOrigins.push(new URL(req.url()).origin);
        });
        previewPage.on("response", (res) => {
          previewResponses.push({
            url: res.url(),
            status: res.status(),
            headers: res.headers(),
          });
        });

        await previewPage.goto(relayRedeemUrl, { waitUntil: "domcontentloaded" });
        await expect(previewPage.locator("h1")).toContainText("Remote Relay Live Preview", {
          timeout: 15_000,
        });
        await expect(previewPage.locator("p")).toContainText("Path: /pay?tab=remote");

        // Final URL MUST be on Relay origin under /v1/environments/:id/preview/app/<sessionId>/pay
        const finalUrl = new URL(previewPage.url());
        expect(finalUrl.origin).toBe(relayOrigin);
        expect(finalUrl.pathname).toMatch(
          new RegExp(`^/v1/environments/${environmentId}/preview/app/[a-f0-9]{24}/pay$`),
        );

        // Strictly ZERO browser requests may touch Host daemon's loopback origin, isolated preview
        // loopback origin, or the upstream preview server directly!
        expect(requestedOrigins.length).toBeGreaterThanOrEqual(2);
        for (const origin of requestedOrigins) {
          expect(origin).toBe(relayOrigin);
          expect(origin).not.toBe(daemonLoopbackOrigin);
          expect(origin).not.toBe(upstream.origin);
          if (grant.previewOrigin) {
            expect(origin).not.toBe(grant.previewOrigin);
          }
        }

        // Security headers MUST be enforced on the proxied Relay response and upstream Set-Cookie stripped.
        const appResponse = previewResponses.find((r) => r.url.includes("/preview/app/"));
        expect(appResponse?.status).toBe(200);
        expect(appResponse?.headers["cache-control"]).toBe("no-store");
        expect(appResponse?.headers["referrer-policy"]).toBe("no-referrer");
        expect(appResponse?.headers["x-content-type-options"]).toBe("nosniff");
        expect(appResponse?.headers["content-security-policy"]).toContain("sandbox");
        expect(appResponse?.headers["set-cookie"]).toBeUndefined();

        // 4. Replaying the single-use grant over Relay fails closed with 403.
        const replayRes = await fetch(relayRedeemUrl, { redirect: "manual" });
        expect(replayRes.status).toBe(403);

        // 5. Unauthenticated request (no preview cookie) to the exact Relay preview URL fails closed with 401.
        const unauthRes = await fetch(previewPage.url());
        expect(unauthRes.status).toBe(401);

        await previewPage.close();
      } finally {
        session.close();
      }
    } finally {
      await remoteContext.close();
      await linked?.dispose();
      await new Promise<void>((resolve) => upstream.server.close(() => resolve()));
      rmSync(root, { recursive: true, force: true });
    }
  });
});
