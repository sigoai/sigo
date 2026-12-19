import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { followDesktopSignIn } from "../../apps/server/test/desktop.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createBot } from "../../contexts/bots/src/client.ts";
import { listConnectors } from "../../contexts/connectors/src/client.ts";
import { getModelAccessOverview } from "../../contexts/model-access/src/client.ts";
import { listRoutines } from "../../contexts/routines/src/client.ts";
import { encodeOpenHeader } from "../../packages/daemon-protocol/src/index.ts";
import { encodeWebToNativeBase64 } from "../../packages/desktop-bridge/src/index.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import {
  createDevice,
  environmentRequest,
  openTestChannel,
  proveGrant,
  verificationCode,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import { startFakeModelProvider, type FakeModelProvider } from "./fake-model-provider.ts";
import { compiledSigo, runDevices } from "./host-daemon-fixture.ts";

// Environment carrier & default-deny RPC service policy verification (ADR-0087 §5, SIGO-1060):
// 1. S1 real-core `@desktop-native` DP-137: Bots, Routines, Connectors, and Model settings operate
//    inside the real WKWebView over Rust's local Host daemon channel with zero browser Secure
//    channels, zero Relay connections, and zero 127.0.0.1 Host daemon dials; denied services
//    (`TerminalService`, `FilesService`, `OwnerAccessService`) are rejected synchronously with
//    `PERMISSION_DENIED` / `carrier_service_denied`.
// 2. S1 real-core `@desktop-native` DP-044: Account & Devices routes `OwnerAccess` through native
//    confirmation (`ConfirmationBroker`): cancel never calls Host daemon; confirm approves, denies,
//    confirms, revokes, toggles local policy, and signs out.

const API_KEY = "sk-ant-e2e-carrier-key-9c4e";

const carrierStateSchema = z.object({
  openedStreams: z.number(),
  deniedStreams: z.number(),
  activeStreams: z.number(),
  lastDeniedService: z.string(),
  lastDeniedCode: z.string(),
  ownerActionsConfirmed: z.number(),
  ownerActionsCancelled: z.number(),
});

function resolveSigoBin(): string | undefined {
  try {
    const bin = compiledSigo();
    return existsSync(bin) ? bin : undefined;
  } catch {
    return undefined;
  }
}

async function startMcpServer(): Promise<{ readonly url: string; readonly server: Server }> {
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8").on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      const parsed = z
        .object({ id: z.number().optional(), method: z.string().optional() })
        .parse(JSON.parse(body || "{}"));
      const result =
        parsed.method === "initialize"
          ? { serverInfo: { name: "Docs MCP", version: "1.0.0" } }
          : {
              tools: [
                {
                  name: "search_docs",
                  description: "Search docs",
                  inputSchema: { type: "object", properties: {} },
                  annotations: { readOnlyHint: true },
                },
              ],
            };
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result }));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function signInNativeDesktop(
  session: NativeDesktopSession,
  site: AccountSite,
  github: ReturnType<typeof fakeGitHub>,
) {
  await session.client.accountSignIn();
  const authUrl = (await session.client.externalUrls()).at(-1);
  expect(authUrl).toBeDefined();
  const { deepLink } = await followDesktopSignIn(site.service, github, authUrl!);
  await session.client.injectDeepLink(deepLink);
  await expect
    .poll(async () => (await session.client.accountSnapshot()).phase, { timeout: 15_000 })
    .toBe("signedIn");
  return session.client.accountSnapshot();
}

async function waitForWebViewText(
  session: NativeDesktopSession,
  substring: string,
  timeout = 20_000,
) {
  await expect
    .poll(
      async () => {
        const text = await session.client.webviewEval(`document.body?.innerText ?? ""`);
        return typeof text === "string" && text.includes(substring);
      },
      { timeout },
    )
    .toBe(true);
}

async function waitForWebViewSelector(
  session: NativeDesktopSession,
  selector: string,
  timeout = 20_000,
) {
  await expect
    .poll(
      async () =>
        Boolean(
          await session.client.webviewEval(
            `Boolean(document.querySelector(${JSON.stringify(selector)}))`,
          ),
        ),
      { timeout },
    )
    .toBe(true);
}

async function clickWebViewSelector(session: NativeDesktopSession, selector: string) {
  await waitForWebViewSelector(session, selector);
  const clicked = await session.client.webviewEval(
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`,
  );
  expect(clicked).toBe(true);
}

async function clickWebViewButtonByText(
  session: NativeDesktopSession,
  label: string,
  timeout = 15_000,
) {
  await expect
    .poll(
      async () =>
        Boolean(
          await session.client.webviewEval(
            `(() => {
              const target = ${JSON.stringify(label)};
              const btns = Array.from(document.querySelectorAll('button, [role="switch"]'));
              const match = btns.find((el) => (el.textContent || el.getAttribute("aria-label") || "").trim() === target);
              if (!match) return false;
              match.click();
              return true;
            })()`,
          ),
        ),
      { timeout },
    )
    .toBe(true);
}

async function setWebViewInputValue(
  session: NativeDesktopSession,
  selector: string,
  value: string,
) {
  await waitForWebViewSelector(session, selector);
  const ok = await session.client.webviewEval(
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, ${JSON.stringify(value)});
      else el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    })()`,
  );
  expect(ok).toBe(true);
}

test.describe("native NSH desktop Environment carrier @desktop-native", () => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native NSH Desktop targets Apple Silicon macOS 14+ (ADR-0087 section 1).",
  );

  let root: string | undefined;
  let site: AccountSite | undefined;
  let session: NativeDesktopSession | undefined;
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let provider: FakeModelProvider | undefined;
  let mcp: { readonly url: string; readonly server: Server } | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => session?.close(),
      () => site?.dispose(),
      () => core?.stop(),
      () => provider?.close(),
      () => (mcp ? new Promise<void>((resolve) => mcp!.server.close(() => resolve())) : undefined),
      () => (root ? rmSync(root, { recursive: true, force: true }) : undefined),
    );
    session = undefined;
    site = undefined;
    core = undefined;
    provider = undefined;
    mcp = undefined;
    root = undefined;
  });

  test("DP-137: Bots, Routines, Connectors, and Model settings run over Rust carrier with zero WebView Relay/TS channels and default-deny enforcement", async () => {
    test.setTimeout(150_000);
    const sigoBin = resolveSigoBin();
    test.skip(
      !sigoBin || !process.env.SIGO_TEST_HC,
      "Requires compiled sigo daemon and SIGO_TEST_HC.",
    );

    root = mkdtempSync("/tmp/sigo-n1060-dp137-");
    chmodSync(root, 0o700);
    core = await startCore(join(root, "core"), "carrier-dp137");
    provider = await startFakeModelProvider({ validApiKeys: [API_KEY] });
    mcp = await startMcpServer();
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });

    session = await launchNativeDesktop(root, {
      coreSocket: core.socketPath,
      serviceOrigin: site.service.origin.origin,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_WEB_DEV_ORIGIN: site.webOrigin,
        SIGO_TEST_MODE: "1",
        SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: provider.baseUrl }),
      },
    });

    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.mounted && st.ready;
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    await expect
      .poll(
        async () => {
          try {
            return (await session!.client.daemonStatus()).daemon?.pid ?? 0;
          } catch {
            return 0;
          }
        },
        { timeout: 25_000 },
      )
      .toBeGreaterThan(0);

    const signedIn = await signInNativeDesktop(session, site, github);

    // Wait for the per-account WKWebView swap after sign-in to settle before instrumenting `window`.
    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.mounted && st.ready && st.accountId === signedIn.accountId;
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    const stateDirectory = join(root, "state");
    const created = await withLocalDaemon(stateDirectory, ({ rpc }) =>
      createBot(rpc, { name: "Nova", preset: "blank", avatar: { seed: 5, tone: 5 } }),
    );

    // Instrument WebSocket & fetch inside WKWebView to prove zero TS Secure channel / zero Relay / zero Host daemon loopback dials.
    await session.client.webviewEval(`(() => {
      const wsUrls = [];
      const fetchUrls = [];
      const OrigWS = window.WebSocket;
      window.WebSocket = function(url, protocols) {
        wsUrls.push(String(url));
        return protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
      };
      window.WebSocket.prototype = OrigWS.prototype;
      const origFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        fetchUrls.push(String(url));
        return origFetch(input, init);
      };
      window.__sigoCarrierAudit = () => ({ wsUrls: [...wsUrls], fetchUrls: [...fetchUrls] });
      return true;
    })()`);

    // 1. Open Bot surface over carrier -> Bot "Nova" loads from isolated Host daemon.
    await session.client.webviewOpenTab({
      tabId: "bot-nova",
      route: `/?bot=${encodeURIComponent(created.bot.id)}`,
      title: "Nova",
    });
    await waitForWebViewText(session, "Nova", 25_000);

    // 2. Open Bot settings -> add MCP Connector + Routine over carrier.
    await clickWebViewSelector(session, '[data-slot="bot-header-capsule"]');
    await clickWebViewButtonByText(session, "Bot settings");

    await clickWebViewSelector(session, '[data-slot="mcp-add-toggle"]');
    await setWebViewInputValue(session, '[data-slot="mcp-url-input"]', mcp.url);
    await clickWebViewSelector(session, '[data-slot="mcp-inspect-button"]');
    await clickWebViewSelector(session, '[data-slot="mcp-save-button"]');
    await waitForWebViewSelector(session, '[data-slot="mcp-connection-row"]');

    await clickWebViewSelector(session, '[data-slot="routine-add-button"]');
    await setWebViewInputValue(session, '[data-slot="routine-name-input"]', "Morning triage");
    await setWebViewInputValue(session, '[data-slot="routine-repeat-select"]', "cron");
    await setWebViewInputValue(session, '[data-slot="routine-cron-input"]', "0 9 * * 1-5");
    await setWebViewInputValue(
      session,
      '[data-slot="routine-instructions-input"]',
      "Summarize open issues.",
    );
    await clickWebViewSelector(session, '[data-slot="routine-save-button"]');
    await waitForWebViewText(session, "Morning triage");

    // 3. Open Settings > Models over carrier -> add Anthropic API key.
    await session.client.webviewOpenTab({
      tabId: "settings-models",
      route: "/?settings=models",
      title: "Models",
    });
    await clickWebViewButtonByText(session, "Add provider", 20_000);
    await clickWebViewSelector(
      session,
      '[data-slot="add-provider-dialog"] [data-slot="add-provider-row"][data-provider-id="anthropic"]',
    );
    await setWebViewInputValue(
      session,
      '[data-slot="add-provider-dialog"] input[type="password"], [data-slot="add-provider-dialog"] input',
      API_KEY,
    );
    await clickWebViewSelector(session, '[data-slot="add-provider-submit"]');
    await waitForWebViewText(session, "Anthropic connected", 20_000);

    // Independently confirm the isolated Host daemon persisted all three mutations.
    const saved = await withLocalDaemon(stateDirectory, async ({ rpc }) => ({
      overview: await getModelAccessOverview(rpc),
      connectors: await listConnectors(rpc),
      routines: await listRoutines(rpc, { botId: created.bot.id }),
    }));
    expect(saved.overview.credentials).toMatchObject([{ provider: "anthropic", keyLast4: "9c4e" }]);
    expect(saved.connectors.connections).toMatchObject([{ connectorId: "mcp" }]);
    expect(saved.routines.routines).toMatchObject([
      { name: "Morning triage", botId: created.bot.id },
    ]);

    // 4. Prove WebView opened ZERO WebSockets to Relay and ZERO fetches to Relay or Host daemon.
    const audit = z
      .object({ wsUrls: z.array(z.string()), fetchUrls: z.array(z.string()) })
      .parse(await session.client.webviewEval(`window.__sigoCarrierAudit()`));
    const relayHost = site.service.relayOrigin.host;
    const allowedHosts = new Set([site.service.origin.host, new URL(site.webOrigin).host]);
    expect(audit.wsUrls.filter((u) => new URL(u).host === relayHost)).toEqual([]);
    const unexpectedLoopback = [...audit.wsUrls, ...audit.fetchUrls]
      .filter((u) => /^https?:|^wss?:/.test(u))
      .map((u) => new URL(u))
      .filter(
        ({ hostname, host }) =>
          /^(127\.|localhost$|\[::1\])/.test(hostname) && !allowedHosts.has(host),
      );
    expect(unexpectedLoopback.map((u) => u.href)).toEqual([]);

    // 5. Prove denied & native-confirm services (`TerminalService`, `FilesService`, `OwnerAccessService`)
    //    are rejected immediately on the raw carrier with `PERMISSION_DENIED` / `carrier_service_denied`.
    const deniedMethods = [
      "/sigo.terminals.v1.TerminalService/SendInput",
      "/sigo.files.v1.FilesService/ReadFile",
      "/sigo.access.v1.OwnerAccessService/ApproveOwnerDevice",
    ];
    for (let i = 0; i < deniedMethods.length; i += 1) {
      const openFrameB64 = encodeWebToNativeBase64({
        requestId: "",
        payload: {
          case: "carrierOpenStream",
          value: {
            streamId: 900 + i,
            environmentId: "",
            priority: 0,
            compressible: false,
            openHeader: encodeOpenHeader({
              method: deniedMethods[i]!,
              deadlineMs: 5_000,
              traceId: `deny-${i}`,
            }),
          },
        },
      });
      const resetRes = z.object({ received: z.boolean(), containsDeniedCode: z.boolean() }).parse(
        await session.client.webviewEval(
          `(async () => {
              const b64 = ${JSON.stringify(openFrameB64)};
              const bin = atob(b64);
              const bytes = new Uint8Array(bin.length);
              for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
              return await new Promise((resolve) => {
                const timer = setTimeout(() => resolve({ received: false, containsDeniedCode: false }), 5000);
                const off = window.sigoDesktopBridge.subscribe((replyBytes) => {
                  const text = new TextDecoder("utf-8", { fatal: false }).decode(replyBytes);
                  if (text.includes("carrier_service_denied")) {
                    clearTimeout(timer);
                    off();
                    resolve({ received: true, containsDeniedCode: true });
                  }
                });
                window.sigoDesktopBridge.send(bytes);
              });
            })()`,
        ),
      );
      expect(resetRes.received).toBe(true);
      expect(resetRes.containsDeniedCode).toBe(true);
    }

    const carrierState = carrierStateSchema.parse(
      await session.client.call("webview.carrierState"),
    );
    expect(carrierState.openedStreams).toBeGreaterThan(0);
    expect(carrierState.deniedStreams).toBeGreaterThanOrEqual(3);
    expect(carrierState.lastDeniedCode).toBe("carrier_service_denied");
  });

  test("DP-044: Account and devices routes OwnerAccess through native ConfirmationBroker (cancel skips daemon, confirm approves/revokes/toggles policy)", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const sigoBin = resolveSigoBin();
    test.skip(
      !sigoBin || !process.env.SIGO_TEST_HC,
      "Requires compiled sigo daemon and SIGO_TEST_HC.",
    );

    root = mkdtempSync("/tmp/sigo-n1060-dp044-");
    chmodSync(root, 0o700);
    mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
    core = await startCore(
      join(root, "core"),
      "carrier-dp044",
      join(root, "herdr-core", "default.sock"),
    );
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    const env = { ...process.env, HOME: root, SIGO_STATE_DIR: join(root, "state") };

    session = await launchNativeDesktop(root, {
      coreSocket: core.socketPath,
      serviceOrigin: site.service.origin.origin,
      env: {
        SIGO_HOST_DAEMON_BIN: sigoBin,
        SIGO_WEB_DEV_ORIGIN: site.webOrigin,
      },
    });

    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.mounted && st.ready;
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    const signedIn = await signInNativeDesktop(session, site, github);

    // Wait for the per-account WKWebView swap after sign-in to settle before instrumenting `window`.
    await expect
      .poll(
        async () => {
          const st = await session!.client.webviewState();
          return st.mounted && st.ready && st.accountId === signedIn.accountId;
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    // Wait for local Host daemon to link and come online on Relay, and get a bearer for the same GitHub account.
    await session.client.call("computers.refresh");
    await routeGitHub(page, github);
    await page.goto(site.entry);
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    await expect(page.getByRole("heading", { name: "My computers" })).toBeVisible({
      timeout: 20_000,
    });
    const bearer = await page.evaluate(() => {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key?.startsWith("sigo-account:")) return localStorage.getItem(key) ?? "";
      }
      return "";
    });
    expect(bearer.length).toBeGreaterThan(0);

    let linkedEnv: { id: string; publicKey: string } | undefined;
    await expect
      .poll(
        async () => {
          const res = await site!.service.fetch("/v1/account/environments", {
            headers: { Authorization: `Bearer ${bearer}` },
          });
          const body = z
            .object({
              environments: z.array(
                z.object({ id: z.string(), publicKey: z.string(), online: z.boolean() }),
              ),
            })
            .parse(await res.json());
          linkedEnv = body.environments.find((e) => e.online);
          return Boolean(linkedEnv);
        },
        { timeout: 25_000 },
      )
      .toBe(true);
    expect(linkedEnv).toBeDefined();

    const accountToken = z.object({ token: z.string() }).parse(
      await (
        await site.service.fetch("/api/auth/token", {
          headers: { Authorization: `Bearer ${bearer}` },
        })
      ).json(),
    ).token;

    const target: EnvironmentTarget = {
      relay: site.service.relayOrigin,
      webOrigin: site.service.webOrigin,
      environmentId: linkedEnv!.id,
      pin: linkedEnv!.publicKey,
      accountToken,
      account: { service: site.service.origin, session: bearer },
    };

    async function requestAccess(device: TestDevice, label: { name: string; kind: string }) {
      const response = await site!.service.fetch(
        `/v1/account/environments/${target.environmentId}/grant`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${bearer}`, "Content-Type": "application/json" },
          body: JSON.stringify({ key: device.key }),
        },
      );
      expect(response.status).toBe(200);
      const { grant } = z.object({ grant: z.string() }).parse(await response.json());
      const proof = await proveGrant(target, device);
      const reply = await environmentRequest(target, "/api/grant", {
        ...proof,
        grant,
        device: label,
      });
      return { reply, challenge: proof.challenge, nonce: proof.nonce };
    }

    // Open Account & Devices Web surface.
    await session.client.webviewOpenTab({
      tabId: "settings-account",
      route: "/?settings=account",
      title: "Account and devices",
    });
    await waitForWebViewText(session, "Devices that can access this computer", 20_000);

    // 1. Auto-trusted new device -> cancel native confirmation skips daemon, confirm dismisses notice.
    const pixel = await createDevice();
    expect((await requestAccess(pixel, { name: "Pixel 8", kind: "phone" })).reply.status).toBe(200);
    await waitForWebViewText(session, "Pixel 8 just connected", 15_000);

    await session.client.setConfirmDialogAnswer("cancel");
    await clickWebViewButtonByText(session, "That's me");
    await expect
      .poll(
        async () =>
          (await session!.client.confirmDialogs()).some(
            (c) => c.actionKind === "owner_confirm_device" && c.decision === "cancel",
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(runDevices(env).output).toContain("New device, unconfirmed");

    await session.client.setConfirmDialogAnswer("confirm");
    await clickWebViewButtonByText(session, "That's me");
    await expect
      .poll(() => runDevices(env).output.includes("New device, unconfirmed"), { timeout: 15_000 })
      .toBe(false);

    // 2. Toggle New-device approval policy -> native confirmation -> updates local Host daemon.
    await clickWebViewSelector(session, '[role="switch"]');
    await expect
      .poll(() => runDevices(env).output.includes("New-device approval: on"), { timeout: 15_000 })
      .toBe(true);

    // 3. Pending approval with verification code -> cancel does NOT approve; confirm approves!
    const ipad = await createDevice();
    const asked = await requestAccess(ipad, { name: "iPad Air", kind: "tablet" });
    expect(asked.reply.status).toBe(202);
    const code = await verificationCode(target.pin, ipad.key, asked.challenge, asked.nonce);
    await waitForWebViewText(session, "iPad Air requests access", 15_000);
    await waitForWebViewText(session, code, 10_000);

    await session.client.setConfirmDialogAnswer("cancel");
    await clickWebViewButtonByText(session, "Approve");
    await expect
      .poll(
        async () =>
          (await session!.client.confirmDialogs()).some(
            (c) =>
              c.actionKind === "owner_approve_device" &&
              c.decision === "cancel" &&
              c.target.includes(code),
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(
      (await environmentRequest(target, "/api/approval", {}, asked.reply.session ?? null)).body,
    ).toEqual({ state: "pending", expiresAt: expect.any(Number) });

    await session.client.setConfirmDialogAnswer("confirm");
    await clickWebViewButtonByText(session, "Approve");
    await expect
      .poll(
        async () =>
          (
            (await environmentRequest(target, "/api/approval", {}, asked.reply.session ?? null))
              .body as { state?: string }
          ).state,
        { timeout: 15_000 },
      )
      .toBe("approved");

    // 4. Revoke iPad Air -> native confirmation -> disconnects Relay channel and removes device.
    await waitForWebViewText(session, "iPad Air", 15_000);
    await session.client.webviewEval(`(() => {
      const items = Array.from(document.querySelectorAll('[role="listitem"]'));
      const row = items.find((el) => (el.textContent || "").includes("iPad Air"));
      const btn = row?.querySelector('button');
      if (btn) btn.click();
      return Boolean(btn);
    })()`);
    await clickWebViewButtonByText(session, "Revoke device");
    const ipadSession = asked.reply.session;
    if (ipadSession) await ipadSession.closed;
    const revokedChannel = await openTestChannel(target, ipad);
    expect(revokedChannel.status.status).toBe("revoked");
    await revokedChannel.session.closed;
    expect(runDevices(env).output).not.toContain("iPad Air");

    // 5. Sign out from Account section -> native account signs out.
    await clickWebViewButtonByText(session, "Sign out");
    await expect
      .poll(async () => (await session!.client.accountSnapshot()).phase, { timeout: 15_000 })
      .toBe("signedOut");

    const carrierState = carrierStateSchema.parse(
      await session.client.call("webview.carrierState"),
    );
    expect(carrierState.ownerActionsCancelled).toBeGreaterThanOrEqual(2);
    expect(carrierState.ownerActionsConfirmed).toBeGreaterThanOrEqual(4);
    void page;
  });
});
