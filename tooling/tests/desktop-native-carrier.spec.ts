import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { createTestSession } from "../../apps/server/test/accounts.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { ownerDevicesSchema } from "../../contexts/access/src/contract.ts";
import { createBot, listBots, sendBotMessage } from "../../contexts/bots/src/client.ts";
import { listConnectors } from "../../contexts/connectors/src/client.ts";
import { connectModelCredential } from "../../contexts/model-access/src/client.ts";
import { listRoutines } from "../../contexts/routines/src/client.ts";
import { encodeOpenHeader } from "../../packages/daemon-protocol/src/index.ts";
import {
  decodeNativeToWebBase64,
  encodeWebToNativeBase64,
  type OwnerAccessActionInit,
} from "../../packages/desktop-bridge/src/index.ts";
import { desktopLaunchEnvironment } from "../dev/src/desktop-launch.ts";
import { routeGitHub, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchNativeDesktop, type NativeDesktopSession } from "./desktop-native-fixture.ts";
import { signInNativeDesktop } from "./desktop-native-sign-in.ts";
import {
  createDevice,
  environmentRequest,
  openTestChannel,
  proveGrant,
  verificationCode,
  type EnvironmentTarget,
  type TestDevice,
} from "./environment-client.ts";
import {
  connectorServerEnv,
  startFakeConnectorService,
  type FakeConnectorService,
} from "./fake-connector-service.ts";
import { startFakeModelProvider } from "./fake-model-provider.ts";
import { compiledSigo, runDevices, trustNewDevices } from "./host-daemon-fixture.ts";

// Environment carrier & default-deny RPC service policy verification (ADR-0087 §5, SIGO-1060):
// 1. S1 real-core `@desktop-native` DP-137: Bots, Routines, and Connectors operate
//    inside the real WKWebView over Rust's local Host daemon channel with zero browser Secure
//    channels, zero Relay connections, and zero 127.0.0.1 Host daemon dials; denied services
//    (`TerminalService`, `FilesService`, `OwnerAccessService`) are rejected synchronously with
//    `PERMISSION_DENIED` / `carrier_service_denied`.
// 2. S1 real-core `@desktop-native` DP-044: the bridge routes `OwnerAccess` through native
//    confirmation (`ConfirmationBroker`): cancel never calls Host daemon; confirm approves,
//    confirms, revokes, and toggles local policy. Sent as bridge frames because native Settings
//    replaced the Web page that used to send them.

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
  let mcp: { readonly url: string; readonly server: Server } | undefined;
  let linear: FakeConnectorService | undefined;

  test.afterEach(async () => {
    await cleanUp(
      () => session?.close(),
      () => site?.dispose(),
      () => core?.stop(),
      () => (mcp ? new Promise<void>((resolve) => mcp!.server.close(() => resolve())) : undefined),
      () => linear?.close(),
      () => (root ? rmSync(root, { recursive: true, force: true }) : undefined),
    );
    linear = undefined;
    session = undefined;
    site = undefined;
    core = undefined;
    mcp = undefined;
    root = undefined;
  });

  /** Launches Desktop on an isolated core and signs in, with no Web surface opened yet. */
  async function launchSignedIn(name: string, env: NodeJS.ProcessEnv = {}) {
    root = mkdtempSync(`/tmp/sigo-n1060-${name}-`);
    chmodSync(root, 0o700);
    core = await startCore(join(root, "core"), `carrier-${name}`);
    const github = fakeGitHub({ ...DEFAULT_GITHUB_USER });
    site = await startAccountSite({ github });
    session = await launchNativeDesktop(root, {
      coreSocket: core.socketPath,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: {
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
        SIGO_TEST_MODE: "1",
        ...env,
      },
    });
    const { client } = session;
    await expect
      .poll(
        async () => {
          try {
            return (await client.daemonStatus()).daemon?.pid ?? 0;
          } catch {
            return 0;
          }
        },
        { timeout: 25_000 },
      )
      .toBeGreaterThan(0);
    const account = await signInNativeDesktop(session, site.service, github);
    return { session, client, account, site, stateDirectory: join(root, "state") };
  }

  /** Clicks a native shell element once it is on screen. */
  async function clickNative(testId: string) {
    await expect
      .poll(() => session!.client.call("test.window.clickElement", { testId }), { timeout: 25_000 })
      .toEqual({ clicked: true });
  }

  async function botSurfaceText() {
    return z
      .string()
      .parse(
        await session!.client.webviewEval(
          `document.querySelector('[data-active="true"] [data-slot="desktop-bot-surface"]')?.innerText ?? ""`,
        ),
      );
  }

  test("DP-137: Bots, Routines, and Connectors run over Rust carrier with zero WebView Relay/TS channels and default-deny enforcement", async () => {
    test.setTimeout(150_000);
    const sigoBin = resolveSigoBin();
    test.skip(
      !sigoBin || !process.env.SIGO_TEST_HC,
      "Requires compiled sigo daemon and SIGO_TEST_HC.",
    );

    const { session, client, account, stateDirectory, site } = await launchSignedIn("dp137");
    mcp = await startMcpServer();
    expect((await client.webviewState()).host.kind).toBe("dormant");

    // First demand happens after sign-in so the initial WKWebView binds the signed-in account store.
    await client.webviewOpenTab({ tabId: "carrier-home", route: "/", title: "Home" });
    await expect
      .poll(
        async () => {
          const st = await client.webviewState();
          return st.host.kind === "ready" && st.accountId === account.accountId;
        },
        { timeout: 25_000 },
      )
      .toBe(true);

    const created = await withLocalDaemon(stateDirectory, ({ rpc }) =>
      createBot(rpc, { name: "Nova", preset: "blank", avatar: { seed: 5, tone: 5 } }),
    );

    // Instrument WebSocket & fetch inside WKWebView to prove zero TS Secure channel / zero Relay / zero Host daemon loopback dials.
    await client.webviewEval(`(() => {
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

    // 1. Click the sidebar row -> Bot "Nova" loads from isolated Host daemon.
    await clickNative(`sidebar-row-bot:${created.bot.id}`);
    await expect.poll(botSurfaceText, { timeout: 25_000 }).toContain("Nova");
    expect((await client.webviewState()).activeRoute).toBe(
      `/computers/${created.bot.environmentId}/bots/${created.bot.id}`,
    );

    // 2. Open Settings of the Bot -> add MCP Connector + Routine over carrier.
    await clickWebViewSelector(session, '[data-slot="bot-home-toggle"]');
    await clickWebViewSelector(session, '[data-slot="bot-settings-tab"]');
    await clickWebViewSelector(session, '[data-slot="bot-connectors-row"]');

    await clickWebViewSelector(session, '[data-slot="connector-add"]');
    await clickWebViewSelector(session, '[data-slot="connector-add-by-url"]');
    await setWebViewInputValue(session, '[data-slot="connector-address-input"]', mcp.url);
    await clickWebViewSelector(session, '[data-slot="connector-step-button"]');
    await waitForWebViewSelector(session, '[data-slot="connector-tool"]');
    await clickWebViewSelector(session, '[data-slot="connector-step-button"]');
    await waitForWebViewSelector(session, '[data-connector-id="mcp"][data-state="connected"]');

    await clickWebViewSelector(session, 'button[aria-label="Back to Settings"]');
    await clickWebViewSelector(session, '[data-slot="bot-about-tab"]');
    await clickWebViewSelector(session, '[data-slot="bot-routines-row"]');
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

    // Independently confirm the isolated Host daemon persisted both mutations.
    const saved = await withLocalDaemon(stateDirectory, async ({ rpc }) => ({
      connectors: await listConnectors(rpc),
      routines: await listRoutines(rpc, { botId: created.bot.id }),
    }));
    expect(saved.connectors.connections).toMatchObject([{ connectorId: "mcp" }]);
    expect(saved.routines.routines).toMatchObject([
      { name: "Morning triage", botId: created.bot.id },
    ]);

    // 3. Prove WebView opened ZERO WebSockets to Relay and ZERO fetches to Relay or Host daemon.
    const audit = z
      .object({ wsUrls: z.array(z.string()), fetchUrls: z.array(z.string()) })
      .parse(await client.webviewEval(`window.__sigoCarrierAudit()`));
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

    // 4. Prove denied & native-confirm services (`TerminalService`, `FilesService`, `OwnerAccessService`)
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
            environmentId: created.bot.environmentId,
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
        await client.webviewEval(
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

    const carrierState = carrierStateSchema.parse(await client.call("webview.carrierState"));
    expect(carrierState.openedStreams).toBeGreaterThan(0);
    expect(carrierState.deniedStreams).toBeGreaterThanOrEqual(3);
    expect(carrierState.lastDeniedCode).toBe("carrier_service_denied");
  });

  test("a Bot proposal can be approved in the Desktop conversation", async () => {
    test.setTimeout(150_000);
    test.skip(!resolveSigoBin() || !process.env.SIGO_TEST_HC, "Requires compiled sigo and hc.");
    const apiKey = "sk-ant-e2e-desktop-proposal";
    let proposed = false;
    const model = await startFakeModelProvider({
      validApiKeys: [apiKey],
      onAnthropicReply(reply) {
        if (proposed) {
          reply.send("The proposal is ready.");
          reply.finish();
          return;
        }
        proposed = true;
        reply.call("bot_propose_bot", {
          name: "Nova",
          summary: "Answers release questions.",
          responsibility: "Explain the release notes.",
        });
      },
    });
    try {
      const { session, client, stateDirectory } = await launchSignedIn("proposal", {
        SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: model.baseUrl }),
      });
      const { bot } = await withLocalDaemon(stateDirectory, async ({ rpc }) => {
        const created = await createBot(rpc, {
          name: "Iris",
          preset: "blank",
          avatar: { seed: 5, tone: 5 },
        });
        await connectModelCredential(rpc, {
          botId: created.bot.id,
          provider: "anthropic",
          modelId: "claude-haiku-4-5",
          apiKey,
        });
        return created;
      });
      await clickNative(`sidebar-row-bot:${bot.id}`);
      await expect
        .poll(async () => (await client.webviewState()).host.kind, { timeout: 25_000 })
        .toBe("ready");
      await expect.poll(botSurfaceText, { timeout: 25_000 }).toContain("Iris");
      await withLocalDaemon(stateDirectory, ({ rpc }) =>
        sendBotMessage(rpc, {
          botId: bot.id,
          conversationId: bot.ownerConversationId,
          text: "Make a Bot for release questions.",
          operationId: "desktop-proposal",
        }),
      );
      const card = '[data-kind="new_bot"]';
      await waitForWebViewSelector(session, card, 30_000);
      await expect.poll(botSurfaceText).toContain("Explain the release notes.");
      await client.windowScreenshot({ path: test.info().outputPath("proposal.png") });
      await clickWebViewSelector(session, `${card} footer button:last-child:not(:disabled)`);
      await expect.poll(botSurfaceText, { timeout: 20_000 }).toContain("Created Nova");
      const { bots } = await withLocalDaemon(stateDirectory, ({ rpc }) => listBots(rpc));
      expect(bots.map(({ name }) => name).sort()).toEqual(["Iris", "Nova"]);
      await client.windowScreenshot({ path: test.info().outputPath("created.png") });
    } finally {
      await model.close();
    }
  });

  test("New Bot in the sidebar opens the dialog, and creating a Bot shows it in the same tab", async () => {
    test.setTimeout(150_000);
    const sigoBin = resolveSigoBin();
    test.skip(
      !sigoBin || !process.env.SIGO_TEST_HC,
      "Requires compiled sigo daemon and SIGO_TEST_HC.",
    );
    const { session, client, stateDirectory } = await launchSignedIn("new-bot");

    await clickNative("sidebar-group-add-bots");
    await expect
      .poll(async () => (await client.webviewState()).host.kind, { timeout: 25_000 })
      .toBe("ready");
    await waitForWebViewSelector(session, '[data-slot="new-bot-dialog"]', 25_000);

    // The dialog is over the whole window and only the dialog is drawn (decision 0197).
    const place = async () =>
      z
        .object({ dialog: z.boolean(), width: z.number(), backdrop: z.string() })
        .parse(
          await client.webviewEval(
            `({ dialog: document.documentElement.hasAttribute("data-sigo-dialog"), width: innerWidth, backdrop: getComputedStyle(document.body).backgroundColor })`,
          ),
        );
    const { contentWidth: windowWidth } = await client.windowSetSize();
    await expect
      .poll(place)
      .toEqual({ dialog: true, width: windowWidth, backdrop: "rgba(0, 0, 0, 0)" });
    expect(await client.webviewState()).toMatchObject({ dialog: true, behindRoute: "" });

    await setWebViewInputValue(session, '[data-slot="new-bot-dialog"] input', "Juniper");
    await client.webviewEval(
      `[...document.querySelectorAll('[data-slot="new-bot-dialog"] footer button')].at(-1).click()`,
    );

    await expect.poll(botSurfaceText, { timeout: 25_000 }).toContain("Juniper");
    const { bots } = await withLocalDaemon(stateDirectory, ({ rpc }) => listBots(rpc));
    expect(bots.map((bot) => bot.name)).toEqual(["Juniper"]);
    await expect
      .poll(async () => {
        const { activeTabId, activeRoute, openTabs } = await client.webviewState();
        return { activeTabId, activeRoute, tabs: openTabs.length };
      })
      .toEqual({
        activeTabId: "bot:new",
        activeRoute: `/computers/${bots[0]?.environmentId}/bots/${bots[0]?.id}`,
        tabs: 1,
      });
    expect(
      await client.webviewEval(`Boolean(document.querySelector('[data-slot="new-bot-dialog"]'))`),
    ).toBe(false);
    // The new Bot's page is back in the work area, beside the sidebar.
    await expect.poll(async () => (await place()).dialog).toBe(false);
    expect((await place()).width).toBeLessThan(windowWidth);
  });

  test("a sign-in to a connector opens the system browser and comes back to the dialog that waits (SIGO-1362)", async () => {
    test.setTimeout(150_000);
    test.skip(
      !resolveSigoBin() || !process.env.SIGO_TEST_HC,
      "Requires compiled sigo daemon and SIGO_TEST_HC.",
    );
    linear = await startFakeConnectorService({
      signIn: "oauth",
      tools: [{ name: "list_issues", readOnly: true, reply: "PAY-7 is open" }],
    });
    const { session, client, account, stateDirectory } = await launchSignedIn(
      "connector-sign-in",
      connectorServerEnv({ linear }),
    );
    await client.webviewOpenTab({ tabId: "carrier-home", route: "/", title: "Home" });
    await expect
      .poll(
        async () => {
          const state = await client.webviewState();
          return state.host.kind === "ready" && state.accountId === account.accountId;
        },
        { timeout: 25_000 },
      )
      .toBe(true);
    const created = await withLocalDaemon(stateDirectory, ({ rpc }) =>
      createBot(rpc, { name: "Iris", preset: "blank", avatar: { seed: 5, tone: 5 } }),
    );
    await clickNative(`sidebar-row-bot:${created.bot.id}`);
    await expect.poll(botSurfaceText, { timeout: 25_000 }).toContain("Iris");
    await clickWebViewSelector(session, '[data-slot="bot-home-toggle"]');
    await clickWebViewSelector(session, '[data-slot="bot-settings-tab"]');
    await clickWebViewSelector(session, '[data-slot="bot-connectors-row"]');
    await clickWebViewSelector(session, '[data-slot="connector-add"]');
    await client.clearExternalUrls();
    await clickWebViewSelector(session, 'button[aria-label="Connect Linear"]');
    await waitForWebViewText(session, "Linear is open in your browser.");

    // The page went to the system browser and not into the window. The account service would send
    // the browser to this address with the same answer.
    const authorize = async () =>
      (await client.externalUrls()).find((url) => url.startsWith(new URL(linear!.url).origin));
    await expect.poll(authorize, { timeout: 15_000 }).toBeTruthy();
    const consent = await (await fetch((await authorize()) ?? "")).text();
    const allow = /href="([^"]+)">Allow/.exec(consent)?.[1]?.replaceAll("&amp;", "&") ?? "";
    const answer = new URL(allow).searchParams;
    await client.injectWorkbenchDeepLink(`sh.sigo.desktop://oauth/callback#${answer}`);

    await waitForWebViewSelector(session, '[data-connector-id="linear"][data-state="connected"]');
    expect(
      await client.webviewEval(`document.querySelector('[data-slot="connector-dialog"]') === null`),
    ).toBe(true);
    const saved = await withLocalDaemon(stateDirectory, ({ rpc }) => listConnectors(rpc));
    expect(saved.connections).toMatchObject([{ connectorId: "linear", status: "active" }]);
    expect(saved.grants).toMatchObject([{ botId: created.bot.id, level: "write" }]);
  });

  test("DP-044: the bridge routes OwnerAccess through native ConfirmationBroker (cancel skips daemon, confirm approves/revokes/toggles policy)", async ({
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
    trustNewDevices(env);

    session = await launchNativeDesktop(root, {
      coreSocket: core.socketPath,
      serviceOrigin: site.service.origin.origin,
      daemon: true,
      env: {
        ...desktopLaunchEnvironment({ webOrigin: site.webOrigin, webData: "instance" }),
      },
    });

    expect((await session.client.webviewState()).host.kind).toBe("dormant");
    const signedIn = await signInNativeDesktop(session, site.service, github);
    expect(signedIn.accountId.length).toBeGreaterThan(0);

    // Wait for local Host daemon to link and come online on Relay, and get a bearer for the same GitHub account.
    await session.client.call("computers.refresh");
    await routeGitHub(page, github);
    await page.goto(site.entry);
    await page.getByRole("button", { name: "Continue with GitHub" }).click();
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible({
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

    /** Sends one owner action over the bridge and returns its payload, or the refusal. */
    async function ownerAction(action: OwnerAccessActionInit) {
      const { replyBase64 } = z.object({ replyBase64: z.string() }).parse(
        await session!.client.call("webview.dispatchBridgeFrame", {
          frameBase64: encodeWebToNativeBase64({
            requestId: crypto.randomUUID(),
            payload: {
              case: "ownerAccessAction",
              value: { environmentId: target.environmentId, action },
            },
          }),
        }),
      );
      const { payload } = decodeNativeToWebBase64(replyBase64);
      if (payload.case !== "ownerAccessAction") throw new Error(`Unexpected reply ${payload.case}`);
      return payload.value.outcome;
    }

    async function deviceId(name: string): Promise<string> {
      const outcome = await ownerAction({ case: "listOwnerDevices", value: {} });
      if (outcome.case !== "payloadJson") throw new Error("Could not list devices.");
      const text = new TextDecoder().decode(outcome.value);
      const { devices, approvals } = ownerDevicesSchema.parse(JSON.parse(text));
      const known = devices.find((device) => device.name === name)?.id;
      const id = known ?? approvals.find((approval) => approval.name === name)?.deviceId;
      if (!id) throw new Error(`No device named ${name}.`);
      return id;
    }

    const cancelled = { case: "error", value: { message: "Action cancelled by user." } };
    const done = { case: "payloadJson" };

    // 1. Auto-trusted new device: cancelling skips the daemon, confirming clears the notice.
    const pixel = await createDevice();
    expect((await requestAccess(pixel, { name: "Pixel 8", kind: "phone" })).reply.status).toBe(200);
    const confirmPixel: OwnerAccessActionInit = {
      case: "confirmOwnerDevice",
      value: { deviceId: await deviceId("Pixel 8") },
    };
    await session.client.setConfirmDialogAnswer("cancel");
    expect(await ownerAction(confirmPixel)).toMatchObject(cancelled);
    expect(await session.client.confirmDialogs()).toContainEqual(
      expect.objectContaining({ actionKind: "owner_confirm_device", decision: "cancel" }),
    );
    expect(runDevices(env).output).toContain("New device, unconfirmed");
    await session.client.setConfirmDialogAnswer("confirm");
    expect(await ownerAction(confirmPixel)).toMatchObject(done);
    expect(runDevices(env).output).not.toContain("New device, unconfirmed");

    // 2. New-device approval policy.
    expect(
      await ownerAction({ case: "setOwnerPolicy", value: { policy: "approve" } }),
    ).toMatchObject(done);
    expect(runDevices(env).output).toContain("New-device approval: on");

    // 3. Pending approval: the dialog names the verification code, and cancelling does not approve.
    const ipad = await createDevice();
    const asked = await requestAccess(ipad, { name: "iPad Air", kind: "tablet" });
    expect(asked.reply.status).toBe(202);
    const code = await verificationCode(target.pin, ipad.key, asked.challenge, asked.nonce);
    const approval = async () =>
      (await environmentRequest(target, "/api/approval", {}, asked.reply.session ?? null)).body;
    const ipadId = await deviceId("iPad Air");
    const approveIpad: OwnerAccessActionInit = {
      case: "approveOwnerDevice",
      value: {
        deviceId: ipadId,
        expectedCode: "",
        hasExpectedApproval: false,
        expectedExpiresAtMs: 0n,
      },
    };
    await session.client.setConfirmDialogAnswer("cancel");
    expect(await ownerAction(approveIpad)).toMatchObject(cancelled);
    expect(await session.client.confirmDialogs()).toContainEqual(
      expect.objectContaining({
        actionKind: "owner_approve_device",
        decision: "cancel",
        target: expect.stringContaining(code),
      }),
    );
    expect(await approval()).toEqual({ state: "pending", expiresAt: expect.any(Number) });
    await session.client.setConfirmDialogAnswer("confirm");
    expect(await ownerAction(approveIpad)).toMatchObject(done);
    await expect.poll(approval, { timeout: 15_000 }).toMatchObject({ state: "approved" });

    // 4. Native Settings lists the device and revokes it: cancelling keeps it, confirming
    //    disconnects its Relay channel.
    const nativeDevices = z
      .object({
        askBeforeConnecting: z.boolean(),
        devices: z.array(z.object({ id: z.string(), name: z.string().nullable() })),
      })
      .parse(await session.client.call("devices.list"));
    expect(nativeDevices.askBeforeConnecting).toBe(true);
    expect(new Set(nativeDevices.devices.map((device) => device.name))).toEqual(
      new Set(["Pixel 8", "iPad Air"]),
    );
    const revokeIpad = () =>
      session!.client.call("devices.revoke", { deviceId: ipadId, name: "iPad Air" });
    await session.client.setConfirmDialogAnswer("cancel");
    expect(await revokeIpad()).toEqual({ done: false });
    expect(runDevices(env).output).toContain("iPad Air");
    await session.client.setConfirmDialogAnswer("confirm");
    expect(await revokeIpad()).toEqual({ done: true });
    expect((await session.client.confirmDialogs()).slice(-2)).toMatchObject([
      { title: "Revoke iPad Air?", confirmLabel: "Revoke", decision: "confirm" },
      {
        title: "Sign out your other apps and browsers?",
        confirmLabel: "Sign out others",
        decision: "confirm",
      },
    ]);
    // The browser of the same account is signed out, and this app is not.
    const browser = await site.service.fetch("/v1/account/environments", {
      headers: { Authorization: `Bearer ${bearer}` },
    });
    expect(browser.status).toBe(401);
    expect(await session.client.call("account.snapshot")).toMatchObject({ phase: "signedIn" });
    await asked.reply.session?.closed;
    // Signing in again does not bring the revoked device back.
    const again = await createTestSession(await site.service.d1(), signedIn.accountId);
    const revokedChannel = await openTestChannel(
      { ...target, account: { service: site.service.origin, session: again } },
      ipad,
    );
    expect(revokedChannel.status.status).toBe("revoked");
    await revokedChannel.session.closed;
    expect(runDevices(env).output).not.toContain("iPad Air");

    const carrierState = carrierStateSchema.parse(
      await session.client.call("webview.carrierState"),
    );
    expect(carrierState.ownerActionsCancelled).toBeGreaterThanOrEqual(2);
    expect(carrierState.ownerActionsConfirmed).toBeGreaterThanOrEqual(3);
    void page;
  });
});
