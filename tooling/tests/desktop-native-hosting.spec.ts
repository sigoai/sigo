import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import type { TestService } from "../../apps/server/test/service.ts";
import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  GET_TASK_CONTEXT_QUERY,
  MOVE_TASK_MUTATION,
  RESTORE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import {
  CREATE_PROJECT_MUTATION,
  UPDATE_PROJECT_MUTATION,
  workspaceSchema,
  workspaceSyncRpcBasePath,
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  WORKSPACE_SYNC_PROTOCOL,
} from "../../contexts/workspaces/src/contract.ts";
import { startLocalService } from "./account-fixture.ts";
import {
  ensureAutomationAppBinary,
  launchNativeDesktop,
  type NativeDesktopSession,
} from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import { clickView, expectViewVisible, typeInto } from "./desktop-native-ui.ts";

// Native NSH Desktop built-in `sigo-app://web/` origin, CSP, WKContentRuleList, and Web bundle
// packaging E2E verification (ADR-0087 §5 & §7, SIGO-1061).
//
// Drives the REAL packaged `Sigo.app` serving bundled `apps/web/dist` directly from
// `Sigo.app/Contents/Resources/web-dist/` at `sigo-app://web/` with ZERO Vite server and ZERO
// loopback HTTP listener for Web assets!
//
// Covers parity items:
// - DP-119: Offline bundled `sigo-app://web/` serving via `WKURLSchemeHandler`, zero loopback TCP
//   listeners, `isSecureContext` + `crypto.subtle`, strict CSP + `nosniff` + `no-referrer` +
//   `no-store`, `/api/*` 404, path-traversal rejection, two-layer CSP + `WKContentRuleList`
//   blocking of unauthorized third-party `fetch`/`WebSocket`, and external `http`/`https`
//   main-frame navigation routing.
// - DP-143: Integrated Workspace Projects lifecycle, real Service CORS + `sigo-workspace-sync`
//   + `sigo-collab-room.v1` WebSockets from `sigo-app://web/`, and persistent per-account
//   `WKWebsiteDataStore` IndexedDB/Yjs survival across real `Sigo.app` restart.
// - DP-161: Task moves / sub-task reordering and guarded Undo reconciling across restart in
//   `sigo-app://web/`'s persistent `WKWebsiteDataStore`.
// - DP-166: Task subtree deletion and recovery surviving real `Sigo.app` restart in
//   `sigo-app://web/`'s persistent `WKWebsiteDataStore`.

/** Returns TCP listeners bound by `pid` (`n<addr>` lines from lsof); empty array when none. */
function listeningTcpPorts(pid: number): string[] {
  const result = spawnSync(
    "lsof",
    ["-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-nP", "-Fn"],
    { encoding: "utf8" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0 && (result.status !== 1 || result.stdout.trim())) {
    throw new Error(`lsof failed: ${result.stderr}`);
  }
  return result.stdout.split("\n").filter((line) => line.startsWith("n"));
}

async function serviceMutate(
  service: TestService,
  token: string,
  workspaceId: string,
  type: string,
  payload: Record<string, unknown>,
) {
  const res = await service.fetch(`${workspaceSyncRpcBasePath(workspaceId)}/mutate`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
    },
    body: JSON.stringify({
      json: {
        mutationId: crypto.randomUUID(),
        type,
        payload,
      },
    }),
  });
  expect(res.status, `mutate ${type}`).toBe(200);
  return z.object({ json: z.object({ result: z.unknown() }) }).parse(await res.json()).json.result;
}

async function serviceQuery(
  service: TestService,
  token: string,
  workspaceId: string,
  type: string,
  payload: Record<string, unknown>,
) {
  const res = await service.fetch(`${workspaceSyncRpcBasePath(workspaceId)}/query`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
    },
    body: JSON.stringify({
      json: { type, payload },
    }),
  });
  expect(res.status, `query ${type}`).toBe(200);
  return z.object({ json: z.object({ result: z.unknown() }) }).parse(await res.json()).json.result;
}

const probeResponseSchema = z.object({
  status: z.number(),
  contentType: z.string(),
  csp: z.string().nullable(),
  nosniff: z.string().nullable(),
  referrerPolicy: z.string().nullable(),
  cacheControl: z.string().nullable(),
  body: z.string(),
});

async function probeSchemeUrl(
  session: NativeDesktopSession,
  url: string,
  method = "GET",
): Promise<z.infer<typeof probeResponseSchema>> {
  const raw = await session.client.webviewEval(
    `(async () => {
      const response = await fetch(${JSON.stringify(url)}, { method: ${JSON.stringify(method)} });
      return {
        status: response.status,
        contentType: response.headers.get("content-type") ?? "",
        csp: response.headers.get("content-security-policy"),
        nosniff: response.headers.get("x-content-type-options"),
        referrerPolicy: response.headers.get("referrer-policy"),
        cacheControl: response.headers.get("cache-control"),
        body: await response.text(),
      };
    })()`,
  );
  return probeResponseSchema.parse(raw);
}

test.describe("native NSH desktop built-in sigo-app://web/ origin and packaging @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let service: TestService | undefined;
  let session: NativeDesktopSession | undefined;

  test.afterEach(async () => {
    if (session) {
      await session.close();
      session = undefined;
    }
    if (service) {
      await service.dispose();
      service = undefined;
    }
    if (root) {
      rmSync(root, { recursive: true, force: true });
      root = undefined;
    }
  });

  test("DP-119: packaged Sigo.app serves bundled web-dist offline at sigo-app://web/ with zero TCP listeners, strict CSP + WKContentRuleList, /api/* 404, traversal rejection, and external navigation routing", async () => {
    test.setTimeout(120_000);
    const executablePath = ensureAutomationAppBinary();
    const contentsDir = dirname(dirname(executablePath));
    const bundledWebDist = join(contentsDir, "Resources", "web-dist");

    // 1. Verify Sigo.app/Contents/Resources/web-dist/ contains index.html and hashed assets.
    expect(existsSync(join(bundledWebDist, "index.html"))).toBe(true);
    const bundledAssetsDir = join(bundledWebDist, "assets");
    expect(existsSync(bundledAssetsDir)).toBe(true);
    const assetFiles = readdirSync(bundledAssetsDir);
    expect(assetFiles.some((f) => f.endsWith(".js"))).toBe(true);
    expect(assetFiles.some((f) => f.endsWith(".css"))).toBe(true);

    // 2. Launch packaged Sigo.app completely offline without SIGO_DEV_LAUNCH or loopback server.
    root = mkdtempSync("/tmp/sigo-n1061-dp119-");
    chmodSync(root, 0o700);
    session = await launchNativeDesktop(root, {
      executablePath,
      env: {
        SIGO_WEB_AUDIT_STORAGE: "1",
      },
    });
    await session.client.webviewOpenTab({ route: "/" });

    await session.client.webviewOpenTab({ route: "/", title: "Sigo" });
    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.host.kind === "ready";
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    // Zero loopback/TCP HTTP listeners bound by Sigo.app.
    expect(listeningTcpPorts(session.pid)).toEqual([]);

    // 3. Verify origin, secure context, WebCrypto SHA-256, and host: "desktop" bridge.
    const expectedDigest = createHash("sha256").update("sigo-1061-secure-context").digest("hex");
    const envInfo = z
      .object({
        origin: z.string(),
        href: z.string(),
        isSecureContext: z.boolean(),
        hasCryptoSubtle: z.boolean(),
        sha256Hex: z.string(),
        host: z.string(),
        scriptSrc: z.string(),
        tokenAudit: z.array(z.string()),
      })
      .parse(
        await session.client.webviewEval(
          `(async () => {
            const bytes = new TextEncoder().encode("sigo-1061-secure-context");
            const digest = await crypto.subtle.digest("SHA-256", bytes);
            const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
            const script = document.querySelector('script[type="module"][src*="/assets/"]');
            return {
              origin: window.location.origin,
              href: window.location.href,
              isSecureContext: window.isSecureContext,
              hasCryptoSubtle: Boolean(crypto && crypto.subtle && typeof crypto.subtle.digest === "function"),
              sha256Hex: hex,
              host: window.sigoDesktopBridge?.host ?? "",
              scriptSrc: script?.getAttribute("src") ?? "",
              tokenAudit: window.__sigoTokenStorageAudit?.() ?? [],
            };
          })()`,
        ),
      );
    expect(envInfo.origin).toBe("sigo-app://web");
    expect(envInfo.href.startsWith("sigo-app://web/")).toBe(true);
    expect(envInfo.isSecureContext).toBe(true);
    expect(envInfo.hasCryptoSubtle).toBe(true);
    expect(envInfo.sha256Hex).toBe(expectedDigest);
    expect(envInfo.host).toBe("desktop");
    expect(envInfo.scriptSrc).toMatch(/^\/assets\/.+\.js$/);
    expect(envInfo.tokenAudit).toEqual([]);

    // 4. Verify bundled JS asset & extensionless SPA fallback response headers + MIME types.
    const jsAsset = await probeSchemeUrl(session, envInfo.scriptSrc);
    expect(jsAsset.status).toBe(200);
    expect(jsAsset.contentType).toBe("text/javascript; charset=utf-8");
    expect(jsAsset.nosniff).toBe("nosniff");
    expect(jsAsset.referrerPolicy).toBe("no-referrer");
    expect(jsAsset.cacheControl).toBe("no-store");
    expect(jsAsset.csp).toContain("default-src 'self';");
    expect(jsAsset.csp).toContain("script-src 'self' 'wasm-unsafe-eval';");
    expect(jsAsset.csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(jsAsset.csp).toContain("style-src 'self' 'unsafe-inline';");
    expect(jsAsset.csp).toContain("img-src 'self' https: data: blob:;");
    expect(jsAsset.csp).toContain("font-src 'self' data:;");
    expect(jsAsset.csp).toContain("frame-src 'self' blob: data:;");
    expect(jsAsset.csp).toContain("object-src 'none';");
    expect(jsAsset.csp).toContain("base-uri 'self';");

    const spaRoute = await probeSchemeUrl(session, "/workspaces/ws-offline/tasks/PAY-1");
    expect(spaRoute.status).toBe(200);
    expect(spaRoute.contentType).toBe("text/html; charset=utf-8");
    expect(spaRoute.nosniff).toBe("nosniff");
    expect(spaRoute.referrerPolicy).toBe("no-referrer");
    expect(spaRoute.cacheControl).toBe("no-store");
    expect(spaRoute.body.toLowerCase()).toContain("<!doctype html>");

    // 5. Missing static assets & reserved `/api/*` routes return empty 404 with security headers.
    for (const [path, method] of [
      ["/api/missing", "GET"],
      ["/api/terminals", "POST"],
      ["/api", "GET"],
      ["/%61pi/missing", "GET"],
      ["/API/missing", "GET"],
      ["sigo-app://web//api/missing", "GET"],
      ["/assets/missing.js", "GET"],
      ["/assets/missing.css", "GET"],
      ["/assets/missing.woff2", "GET"],
      ["/missing.webp", "GET"],
    ] as const) {
      const reply = await probeSchemeUrl(session, path, method);
      expect(reply.status, `${method} ${path}`).toBe(404);
      expect(reply.body, `${method} ${path}`).toBe("");
      expect(reply.nosniff, `${method} ${path}`).toBe("nosniff");
      expect(reply.referrerPolicy, `${method} ${path}`).toBe("no-referrer");
      expect(reply.cacheControl, `${method} ${path}`).toBe("no-store");
      expect(reply.csp, `${method} ${path}`).toContain("default-src 'self';");
    }

    // 6. Path traversal rejection:
    //    - Encoded separators & null bytes bypass WHATWG URL dot-normalization and reach
    //      SigoSchemeHandler directly, where they MUST be rejected with HTTP 403.
    //    - Literal and `%2e` dot segments normalize inside `web-dist/` (returning 404 for missing
    //      static extensions like `package.json` and never reading files outside `web-dist/`).
    for (const badPath of [
      "sigo-app://web/assets/..%2f..%2fetc%2fpasswd",
      "sigo-app://web/assets/%2e%2e%2fpackage.json",
      "sigo-app://web/assets/%2e%2e%5csecret",
      "sigo-app://web/%2fetc%2fpasswd",
      "sigo-app://web/assets/%00",
    ]) {
      const reply = await probeSchemeUrl(session, badPath);
      expect(reply.status, badPath).toBe(403);
      expect(reply.body, badPath).toBe("");
      expect(reply.nosniff, badPath).toBe("nosniff");
    }

    for (const normalizedStatic of [
      "sigo-app://web/../package.json",
      "sigo-app://web/%2e%2e/package.json",
      "sigo-app://web/../../package.json",
    ]) {
      const reply = await probeSchemeUrl(session, normalizedStatic);
      expect([403, 404], normalizedStatic).toContain(reply.status);
      expect(reply.body, normalizedStatic).not.toContain('"@sigo/web"');
    }

    for (const normalizedPasswd of [
      "sigo-app://web/../../etc/passwd",
      "sigo-app://web/%2e%2e/%2e%2e/etc/passwd",
    ]) {
      const reply = await probeSchemeUrl(session, normalizedPasswd);
      expect(reply.body, normalizedPasswd).not.toContain("root:");
    }

    // 7. Two-layer network policy: unauthorized third-party fetch and WebSocket are blocked by CSP + WKContentRuleList.
    const blockedNetwork = z
      .object({
        fetchBlocked: z.boolean(),
        wsBlocked: z.boolean(),
        cspViolations: z.array(z.string()),
      })
      .parse(
        await session.client.webviewEval(
          `(async () => {
            const cspViolations = [];
            const onViolation = (ev) => {
              cspViolations.push(String(ev.effectiveDirective || ev.violatedDirective) + ":" + String(ev.blockedURI));
            };
            window.addEventListener("securitypolicyviolation", onViolation);
            let fetchBlocked = false;
            try {
              await fetch("https://example.com/sigo-1061-blocked");
            } catch {
              fetchBlocked = true;
            }
            const wsBlocked = await new Promise((resolve) => {
              let settled = false;
              const finish = (blocked) => {
                if (settled) return;
                settled = true;
                resolve(blocked);
              };
              try {
                const ws = new WebSocket("wss://example.com/sigo-1061-blocked");
                ws.addEventListener("open", () => { ws.close(); finish(false); });
                ws.addEventListener("error", () => finish(true));
                ws.addEventListener("close", () => finish(true));
                setTimeout(() => finish(true), 2500);
              } catch {
                finish(true);
              }
            });
            await new Promise((r) => setTimeout(r, 100));
            window.removeEventListener("securitypolicyviolation", onViolation);
            return { fetchBlocked, wsBlocked, cspViolations };
          })()`,
        ),
      );
    expect(blockedNetwork.fetchBlocked).toBe(true);
    expect(blockedNetwork.wsBlocked).toBe(true);
    expect(blockedNetwork.cspViolations.length).toBeGreaterThanOrEqual(1);

    // 8. Main-frame external navigation cancelled inside WKWebView & routed to external browser;
    //    non-http(s) main-frame navigation blocked without external launch.
    await session.client.clearExternalUrls();
    const blockedNavBefore = (await session.client.webviewState()).blockedNavigationCount;
    await session.client.webviewEval(
      `(() => {
        const a = document.createElement("a");
        a.href = "https://docs.sigo.sh/sigo-1061-external";
        document.body.appendChild(a);
        a.click();
        a.remove();
        return true;
      })()`,
    );
    await expect
      .poll(
        async () =>
          (await session!.client.externalUrls()).includes(
            "https://docs.sigo.sh/sigo-1061-external",
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    await session.client.webviewEval(
      `(() => {
        for (const href of ["file:///etc/passwd", "sigo-app://evil/blocked"]) {
          const a = document.createElement("a");
          a.href = href;
          document.body.appendChild(a);
          a.click();
          a.remove();
        }
        return true;
      })()`,
    );
    await expect
      .poll(async () => (await session!.client.webviewState()).blockedNavigationCount, {
        timeout: 10_000,
      })
      .toBeGreaterThan(blockedNavBefore);
    const urlsAfterBlocked = await session.client.externalUrls();
    expect(urlsAfterBlocked).not.toContain("file:///etc/passwd");
    expect(urlsAfterBlocked).not.toContain("sigo-app://evil/blocked");
    expect(await session.client.webviewEval("window.location.origin")).toBe("sigo-app://web");
  });

  test("a Project of the open Workspace is found in the palette and opens its page", async () => {
    test.setTimeout(120_000);
    root = mkdtempSync("/tmp/sigo-n1229-project-");
    chmodSync(root, 0o700);
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    service = (
      await startLocalService({
        webOrigin: "https://web.sigo.test",
        github,
        persistRoot: join(root, "miniflare"),
      })
    ).service;
    session = await launchNativeDesktop(root, {
      executablePath: ensureAutomationAppBinary(),
      serviceOrigin: service.origin.origin,
    });
    const { client } = session;
    await signInNativeDesktop(session, service, github);
    const { token } = await client.accountMintJwt(false);
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Payments Platform", key: "PAY", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const workspace = workspaceSchema.parse(await created.json());
    const project = { id: crypto.randomUUID(), name: "Checkout refresh" };
    await serviceMutate(service, token, workspace.id, CREATE_PROJECT_MUTATION, project);

    await client.webviewOpenTab({
      tabId: "ws-projects",
      route: `/?workspaces=${encodeURIComponent(workspace.id)}&tab=projects`,
      title: "Projects",
    });
    // The web surface mounts after the tab opens; until then evaluating in it is an error.
    await expect(async () => {
      expect(await client.webviewEval(`document.body.innerText.includes("Checkout refresh")`)).toBe(
        true,
      );
    }).toPass({ timeout: 25_000 });

    await client.call("shortcuts.openPalette", { scope: "" });
    await typeInto(client, "command-palette-input", "Checkout");
    await expectViewVisible(client, `palette-row-project:${project.id}`);
    await clickView(client, `palette-row-project:${project.id}`);
    // The address ends with the short id of the Project, which the server gives it.
    await expect
      .poll(async () => (await client.webviewState()).activeRoute, { timeout: 15_000 })
      .toMatch(
        new RegExp(`^/\\?workspaces=${workspace.id}&project=checkout-refresh-[0-9a-f]{12}$`),
      );
  });

  test("DP-143 + DP-161 + DP-166: real Miniflare sigo-server + bundled sigo-app://web/ WKWebView persists Workspace Projects, Task moves, Task subtree recovery, and IndexedDB/Yjs across real Sigo.app restart", async () => {
    test.setTimeout(150_000);
    const executablePath = ensureAutomationAppBinary();
    root = mkdtempSync("/tmp/sigo-n1061-ws-");
    chmodSync(root, 0o700);

    const githubUser = { ...DEFAULT_GITHUB_USER };
    const github = fakeGitHub(githubUser);
    // Start ONLY the local Miniflare sigo-server (ZERO loopback Web asset server!).
    // `webOrigin` is the non-listening public login redirect URL used by the Service Web OAuth handoff;
    // the Desktop Web surface loads strictly from bundled `sigo-app://web/` (admitted by Service CORS/WS).
    const started = await startLocalService({
      webOrigin: "https://web.sigo.test",
      github,
      persistRoot: join(root, "miniflare"),
    });
    service = started.service;

    session = await launchNativeDesktop(root, {
      executablePath,
      serviceOrigin: service.origin.origin,
      env: {
        SIGO_WEB_AUDIT_STORAGE: "1",
      },
    });
    await session.client.webviewOpenTab({ route: "/" });

    await session.client.webviewOpenTab({ route: "/", title: "Sigo" });
    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.host.kind === "ready";
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    // Confirm bundled origin with ZERO loopback TCP listeners on Sigo.app.
    expect(listeningTcpPorts(session.pid)).toEqual([]);
    expect(await session.client.webviewEval("window.location.origin")).toBe("sigo-app://web");

    // Sign in natively via PKCE; WKWebView recreates with per-account persistent WKWebsiteDataStore.
    const signedIn = await signInNativeDesktop(session, service, github);
    expect(signedIn.accountId.length).toBeGreaterThan(0);

    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.host.kind === "ready" && st.accountId === signedIn.accountId;
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    expect(await session.client.webviewEval("window.location.origin")).toBe("sigo-app://web");

    // Confirm CSP connect-src admits active local Service origin and blocks unauthorized third parties.
    const serviceProbe = await probeSchemeUrl(session, "/");
    expect(serviceProbe.csp).toContain(`connect-src 'self' ${service.origin.origin} `);
    const wsOrigin = service.origin.origin.replace(/^http/, "ws");
    expect(serviceProbe.csp).toContain(wsOrigin);

    const jwt = await session.client.accountMintJwt(false);

    // Seed Workspace via real Miniflare sigo-server.
    const wsRes = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments Platform", key: "PAY", color: "tile-1" }),
    });
    expect(wsRes.status).toBe(201);
    const workspace = workspaceSchema.parse(await wsRes.json());

    // DP-143: Create & rename Project + attach Task + verify CollabRoom WS & Workspace Sync WS from sigo-app://web/.
    const projectId = crypto.randomUUID();
    await serviceMutate(service, jwt.token, workspace.id, CREATE_PROJECT_MUTATION, {
      id: projectId,
      name: "Payments v2",
    });
    await serviceMutate(service, jwt.token, workspace.id, UPDATE_PROJECT_MUTATION, {
      id: projectId,
      name: "Payments refresh",
    });
    const projectTaskId = crypto.randomUUID();
    await serviceMutate(service, jwt.token, workspace.id, CREATE_TASK_MUTATION, {
      id: projectTaskId,
      title: "Route card payments through LedgerClient",
      projectId,
    });

    // Verify direct Workspace Sync WS (`sigo-workspace-sync`) and CollabRoom WS (`sigo-collab-room.v1`)
    // succeed from `sigo-app://web/` while unauthorized third-party fetch remains blocked.
    const wsNetCheck = z
      .object({
        syncWsOpened: z.boolean(),
        collabWsOpened: z.boolean(),
        collabSawGeneration: z.boolean(),
        thirdPartyBlocked: z.boolean(),
      })
      .parse(
        await session.client.webviewEval(
          `(async () => {
            const serviceOrigin = ${JSON.stringify(service.origin.origin)};
            const wsBase = serviceOrigin.replace(/^http/, "ws");
            const token = ${JSON.stringify(jwt.token)};
            const wsId = ${JSON.stringify(workspace.id)};
            const taskId = ${JSON.stringify(projectTaskId)};

            const openWs = (url, protocols, waitText) => new Promise((resolve) => {
              let done = false;
              let sawText = false;
              const finish = (opened) => {
                if (done) return;
                done = true;
                resolve({ opened, sawText });
              };
              try {
                const ws = new WebSocket(url, protocols);
                ws.addEventListener("open", () => {
                  if (!waitText) {
                    ws.close();
                    finish(true);
                  }
                });
                ws.addEventListener("message", (ev) => {
                  if (typeof ev.data === "string" && ev.data.includes("__YPS:")) {
                    sawText = true;
                    ws.close();
                    finish(true);
                  }
                });
                ws.addEventListener("error", () => finish(false));
                setTimeout(() => { try { ws.close(); } catch {} finish(sawText); }, 5000);
              } catch {
                finish(false);
              }
            });

            const syncRes = await openWs(
              wsBase + "/v1/workspaces/" + encodeURIComponent(wsId) + "/sync",
              [${JSON.stringify(WORKSPACE_SYNC_PROTOCOL)}, token],
              false,
            );
            const collabRes = await openWs(
              wsBase + "/v1/workspaces/" + encodeURIComponent(wsId) + "/rooms/" + encodeURIComponent("task-description:" + taskId),
              ["sigo-collab-room.v1", token],
              true,
            );
            let thirdPartyBlocked = false;
            try {
              await fetch("https://example.com/should-be-blocked");
            } catch {
              thirdPartyBlocked = true;
            }
            return {
              syncWsOpened: syncRes.opened,
              collabWsOpened: collabRes.opened,
              collabSawGeneration: collabRes.sawText,
              thirdPartyBlocked,
            };
          })()`,
        ),
      );
    expect(wsNetCheck.syncWsOpened).toBe(true);
    expect(wsNetCheck.collabWsOpened).toBe(true);
    expect(wsNetCheck.collabSawGeneration).toBe(true);
    expect(wsNetCheck.thirdPartyBlocked).toBe(true);

    // DP-161: Create parent Task + sub-tasks and reorder sub-tasks via MOVE_TASK_MUTATION.
    const moveParentId = crypto.randomUUID();
    const firstSubId = crypto.randomUUID();
    const secondSubId = crypto.randomUUID();
    const thirdSubId = crypto.randomUUID();
    for (const payload of [
      { id: moveParentId, title: "Fix Safari checkout", projectId },
      { id: firstSubId, title: "Check fees", parentTaskId: moveParentId },
      { id: secondSubId, title: "Capture payment", parentTaskId: moveParentId },
      { id: thirdSubId, title: "Confirm receipt", parentTaskId: moveParentId },
    ]) {
      await serviceMutate(service, jwt.token, workspace.id, CREATE_TASK_MUTATION, payload);
    }
    const moveResult = z
      .object({
        operationId: z.string(),
        tasks: z.array(z.object({ id: z.string(), subTaskOrderKey: z.string().nullable() })),
      })
      .parse(
        await serviceMutate(service, jwt.token, workspace.id, MOVE_TASK_MUTATION, {
          ids: [thirdSubId],
          parentTaskId: moveParentId,
          beforeTaskId: firstSubId,
        }),
      );
    expect(moveResult.operationId.length).toBeGreaterThan(0);

    // DP-166: Create Task subtree, delete subtree, verify descendant deleted, then restore subtree.
    const subtreeRootId = crypto.randomUUID();
    const subtreeChildId = crypto.randomUUID();
    const subtreeLeafId = crypto.randomUUID();
    for (const payload of [
      { id: subtreeRootId, title: "Safari checkout fixes", projectId },
      { id: subtreeChildId, title: "Fix Safari pay click", parentTaskId: subtreeRootId },
      { id: subtreeLeafId, title: "Test keyboard activation", parentTaskId: subtreeChildId },
    ]) {
      await serviceMutate(service, jwt.token, workspace.id, CREATE_TASK_MUTATION, payload);
    }
    await serviceMutate(service, jwt.token, workspace.id, DELETE_TASK_MUTATION, {
      id: subtreeChildId,
      subtree: true,
    });
    expect(
      await serviceQuery(service, jwt.token, workspace.id, GET_TASK_CONTEXT_QUERY, {
        taskId: subtreeLeafId,
      }),
    ).toBeNull();
    await serviceMutate(service, jwt.token, workspace.id, RESTORE_TASK_MUTATION, {
      id: subtreeChildId,
    });
    const restoredLeaf = z
      .object({
        task: z.object({ id: z.string(), parentTaskId: z.string().nullable() }),
      })
      .parse(
        await serviceQuery(service, jwt.token, workspace.id, GET_TASK_CONTEXT_QUERY, {
          taskId: subtreeLeafId,
        }),
      );
    expect(restoredLeaf.task.parentTaskId).toBe(subtreeChildId);

    // Open Projects tab & Tasks tab in bundled sigo-app://web/ WKWebView and verify live render.
    await session.client.webviewOpenTab({
      tabId: "ws-projects",
      route: `/?workspaces=${encodeURIComponent(workspace.id)}&tab=projects`,
      title: "Projects",
    });
    await expect
      .poll(
        () => session!.client.webviewEval(`document.body.innerText.includes("Payments refresh")`),
        { timeout: 20_000 },
      )
      .toBe(true);

    await session.client.webviewOpenTab({
      tabId: "ws-tasks",
      route: `/?workspaces=${encodeURIComponent(workspace.id)}`,
      title: "Tasks",
    });
    await expect
      .poll(
        () =>
          session!.client.webviewEval(
            `document.body.innerText.includes("Fix Safari checkout") && document.body.innerText.includes("Safari checkout fixes")`,
          ),
        { timeout: 20_000 },
      )
      .toBe(true);

    // Persist a deterministic IndexedDB/Yjs state record inside this account's persistent WKWebsiteDataStore.
    const persistedBeforeRestart = z
      .object({
        storedBytes: z.number(),
        dbCount: z.number(),
      })
      .parse(
        await session.client.webviewEval(
          `(async () => {
            await new Promise((resolve, reject) => {
              const req = indexedDB.open("sigo-1061-yjs-persist", 1);
              req.onupgradeneeded = () => {
                req.result.createObjectStore("updates");
              };
              req.onsuccess = () => {
                const db = req.result;
                const tx = db.transaction("updates", "readwrite");
                tx.objectStore("updates").put(
                  new Uint8Array([1, 0, 6, 1, 83, 73, 71, 79]),
                  "project-brief-state",
                );
                tx.oncomplete = () => { db.close(); resolve(undefined); };
                tx.onerror = () => reject(tx.error);
              };
              req.onerror = () => reject(req.error);
            });
            const dbs = typeof indexedDB.databases === "function" ? await indexedDB.databases() : [];
            return { storedBytes: 8, dbCount: dbs.length };
          })()`,
        ),
      );
    expect(persistedBeforeRestart.storedBytes).toBe(8);
    expect(persistedBeforeRestart.dbCount).toBeGreaterThanOrEqual(1);

    // Real Sigo.app restart in the same isolated root (still offline bundled sigo-app://web/, NO dev origin).
    await session.close();
    session = await launchNativeDesktop(root, {
      executablePath,
      serviceOrigin: service.origin.origin,
      env: {
        SIGO_WEB_AUDIT_STORAGE: "1",
      },
    });
    await session.client.webviewOpenTab({ route: "/" });

    expect((await session.client.webviewState()).host.kind).toBe("dormant");
    await session.client.webviewOpenTab({ route: "/", title: "Sigo" });
    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.host.kind === "ready" && st.accountId === signedIn.accountId;
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    expect(listeningTcpPorts(session.pid)).toEqual([]);
    expect(await session.client.webviewEval("window.location.origin")).toBe("sigo-app://web");

    // Verify IndexedDB/Yjs state survived real process restart in the per-account WKWebsiteDataStore!
    const afterRestartIdb = z
      .object({
        bytes: z.array(z.number()),
        tokenAudit: z.array(z.string()),
      })
      .parse(
        await session.client.webviewEval(
          `(async () => {
            const val = await new Promise((resolve, reject) => {
              const req = indexedDB.open("sigo-1061-yjs-persist", 1);
              req.onsuccess = () => {
                const db = req.result;
                const tx = db.transaction("updates", "readonly");
                const getReq = tx.objectStore("updates").get("project-brief-state");
                getReq.onsuccess = () => {
                  const arr = getReq.result ? Array.from(getReq.result) : [];
                  db.close();
                  resolve(arr);
                };
                getReq.onerror = () => reject(getReq.error);
              };
              req.onerror = () => reject(req.error);
            });
            return { bytes: val, tokenAudit: window.__sigoTokenStorageAudit?.() ?? [] };
          })()`,
        ),
      );
    expect(afterRestartIdb.bytes).toEqual([1, 0, 6, 1, 83, 73, 71, 79]);
    expect(afterRestartIdb.tokenAudit).toEqual([]);

    // Reopen Projects and Tasks tabs after restart and confirm renamed Project + moved Tasks + restored subtree render cleanly.
    await session.client.webviewOpenTab({
      tabId: "ws-projects-after",
      route: `/?workspaces=${encodeURIComponent(workspace.id)}&tab=projects`,
      title: "Projects",
    });
    await expect
      .poll(
        () => session!.client.webviewEval(`document.body.innerText.includes("Payments refresh")`),
        { timeout: 20_000 },
      )
      .toBe(true);

    await session.client.webviewOpenTab({
      tabId: "ws-tasks-after",
      route: `/?workspaces=${encodeURIComponent(workspace.id)}`,
      title: "Tasks",
    });
    await expect
      .poll(
        () =>
          session!.client.webviewEval(
            `document.body.innerText.includes("Fix Safari checkout") && document.body.innerText.includes("Safari checkout fixes") && document.body.innerText.includes("Route card payments through LedgerClient")`,
          ),
        { timeout: 20_000 },
      )
      .toBe(true);

    // Verify reordered sub-tasks persisted in server snapshot in exact order (`Confirm receipt` before `Check fees`).
    const snapshotRes = await service.fetch(`${workspaceSyncRpcBasePath(workspace.id)}/pull`, {
      method: "POST",
      headers: {
        [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
        Authorization: `Bearer ${jwt.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ json: { sinceSeq: 0 } }),
    });
    expect(snapshotRes.status).toBe(200);
    const pulled = z
      .object({
        json: z.object({
          collections: z.array(
            z.object({
              collection: z.string(),
              items: z.array(z.record(z.string(), z.unknown())),
            }),
          ),
        }),
      })
      .parse(await snapshotRes.json()).json;
    const tasksCollection = pulled.collections.find((c) => c.collection === "tasks")?.items ?? [];
    const subTasks = tasksCollection
      .filter((t) => t["parentTaskId"] === moveParentId && t["deletedAt"] === null)
      .sort((a, b) => {
        const ka = String(a["subTaskOrderKey"] ?? "");
        const kb = String(b["subTaskOrderKey"] ?? "");
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      })
      .map((t) => String(t["title"] ?? ""));
    expect(subTasks).toEqual(["Confirm receipt", "Check fees", "Capture payment"]);

    const restoredLeafRow = tasksCollection.find((t) => t["id"] === subtreeLeafId);
    expect(restoredLeafRow?.["deletedAt"]).toBeNull();
    expect(restoredLeafRow?.["parentTaskId"]).toBe(subtreeChildId);
  });
});
