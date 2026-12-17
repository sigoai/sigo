import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { createBot } from "../../contexts/bots/src/client.ts";
import { listConnectors } from "../../contexts/connectors/src/client.ts";
import { getModelAccessOverview } from "../../contexts/model-access/src/client.ts";
import { listRoutines } from "../../contexts/routines/src/client.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { launchDesktop, signInDesktop } from "./desktop-fixture.ts";
import { startFakeModelProvider, type FakeModelProvider } from "./fake-model-provider.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";

// Model settings, Connectors, and Routines over the shared Environment channel (SIGO-983, ADR-0084):
// the same pages work through Relay and in Desktop, where the renderer never dials 127.0.0.1.

const API_KEY = "sk-ant-e2e-channel-key-4f2a";

/** Minimal remote MCP server with one read-only tool. */
async function startMcpServer(): Promise<{ readonly url: string; readonly server: Server }> {
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8").on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      const { id, method } = JSON.parse(body || "{}") as { id?: number; method?: string };
      const result =
        method === "initialize"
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
      response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** Use all three settings surfaces for one Bot, then read what the Host daemon saved. */
async function exerciseSettings(options: {
  readonly page: Page;
  readonly stateDirectory: string;
  readonly botId: string;
  readonly mcpUrl: string;
}): Promise<void> {
  const { page, stateDirectory, botId, mcpUrl } = options;
  const sidebar = page.getByRole("complementary", { name: "Sidebar" });
  await sidebar.locator(`[data-slot="bot-row"][data-bot-id="${botId}"]`).click();
  await page.locator('[data-slot="bot-header-capsule"]').click();
  await page.getByRole("button", { name: "Bot settings" }).click();

  const advanced = page.getByRole("region", { name: "Advanced" });
  await advanced.locator('[data-slot="mcp-add-toggle"]').click();
  await advanced.locator('[data-slot="mcp-url-input"]').fill(mcpUrl);
  await advanced.locator('[data-slot="mcp-inspect-button"]').click();
  await advanced.locator('[data-slot="mcp-save-button"]').click();
  await expect(advanced.locator('[data-slot="mcp-connection-row"]')).toBeVisible();

  const routines = page.locator('[data-slot="bot-triggers-and-automations"]');
  await routines.locator('[data-slot="routine-add-button"]').click();
  await routines.locator('[data-slot="routine-name-input"]').fill("Morning triage");
  await routines.locator('[data-slot="routine-repeat-select"]').selectOption("cron");
  await routines.locator('[data-slot="routine-cron-input"]').fill("0 9 * * 1-5");
  await routines.locator('[data-slot="routine-instructions-input"]').fill("Summarize open issues.");
  await routines.locator('[data-slot="routine-save-button"]').click();
  await expect(routines.locator('[data-slot="routine-row"]')).toContainText("Morning triage");

  const modelsUrl = new URL(page.url());
  modelsUrl.searchParams.set("settings", "models");
  await page.goto(modelsUrl.href, { waitUntil: "domcontentloaded" });
  const models = page.locator('[data-slot="models-settings-page"]');
  await models.getByRole("button", { name: "Add provider" }).first().click({ timeout: 15_000 });
  const dialog = page.locator('[data-slot="add-provider-dialog"]');
  await dialog.locator('[data-slot="add-provider-row"][data-provider-id="anthropic"]').click();
  await dialog.getByLabel("API key").fill(API_KEY);
  await dialog.locator('[data-slot="add-provider-submit"]').click();
  await expect(dialog.getByRole("heading", { name: "Anthropic connected" })).toBeVisible({
    timeout: 15_000,
  });

  const saved = await withLocalDaemon(stateDirectory, async ({ rpc }) => ({
    overview: await getModelAccessOverview(rpc),
    connectors: await listConnectors(rpc),
    routines: await listRoutines(rpc, { botId }),
  }));
  expect(saved.overview.credentials).toMatchObject([{ provider: "anthropic", keyLast4: "4f2a" }]);
  expect(saved.connectors.connections).toMatchObject([{ connectorId: "mcp" }]);
  expect(saved.routines.routines).toMatchObject([{ name: "Morning triage", botId }]);
}

function providerEnv(provider: FakeModelProvider): Record<string, string> {
  return {
    SIGO_TEST_MODE: "1",
    SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: provider.baseUrl }),
  };
}

const bot = { name: "Nova", preset: "blank", avatar: { seed: 5, tone: 5 } } as const;

test("model settings, Connectors, and Routines work through Relay", async ({ browser }) => {
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-settings-relay-");
  const provider = await startFakeModelProvider({ validApiKeys: [API_KEY] });
  const mcp = await startMcpServer();
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let linked: LinkedEnvironment | undefined;
  const context = await browser.newContext();
  try {
    core = await startCore(join(root, "core"), "settings-probe");
    linked = await startLinkedEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
      env: providerEnv(provider),
    });
    const stateDirectory = join(root, "state");
    const created = await withLocalDaemon(stateDirectory, ({ rpc }) => createBot(rpc, bot));
    const page = await context.newPage();
    await linked.signIn(page);
    await page.goto(linked.remoteHref, { waitUntil: "domcontentloaded" });
    await exerciseSettings({ page, stateDirectory, botId: created.bot.id, mcpUrl: mcp.url });
  } finally {
    await cleanUp(
      () => context.close(),
      () => linked?.dispose(),
      () => core?.stop(),
      () => provider.close(),
      () => mcp.server.close(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});

test("model settings, Connectors, and Routines work in Desktop without dialing 127.0.0.1 @desktop", async () => {
  test.setTimeout(120_000);
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !process.env.SIGO_TEST_HC,
    "Requires Electron and an isolated real core.",
  );
  const root = mkdtempSync("/tmp/sigo-settings-desktop-");
  const provider = await startFakeModelProvider({ validApiKeys: [API_KEY] });
  const mcp = await startMcpServer();
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let app: Awaited<ReturnType<typeof launchDesktop>> | undefined;
  let site: AccountSite | undefined;
  try {
    const github = fakeGitHub();
    site = await startAccountSite({ github });
    core = await startCore(join(root, "core"), "settings-probe");
    await seedSinglePaneSpace(core.socketPath);
    app = await launchDesktop(root, site.service.origin, {
      env: { HC_SOCKET: core.socketPath, ...providerEnv(provider) },
    });
    const page = await app.firstWindow();
    await expect(page.getByRole("link", { name: "settings-probe", exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await signInDesktop(app, page, site.service, github);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible({ timeout: 20_000 });
    const stateDirectory = join(root, "state");
    const created = await withLocalDaemon(stateDirectory, ({ rpc }) => createBot(rpc, bot));

    // Electron's session sees page and Worker traffic alike; the reload covers channel setup.
    await app.evaluate(({ BrowserWindow }) => {
      const urls: string[] = [];
      Reflect.set(globalThis, "sigoDialedUrls", urls);
      BrowserWindow.getAllWindows()[0]?.webContents.session.webRequest.onBeforeRequest(
        (details, callback) => {
          urls.push(details.url);
          callback({});
        },
      );
    });
    await page.goto(new URL("/", page.url()).href, { waitUntil: "domcontentloaded" });
    await exerciseSettings({ page, stateDirectory, botId: created.bot.id, mcpUrl: mcp.url });

    const dialed = await app.evaluate(
      () => Reflect.get(globalThis, "sigoDialedUrls") as readonly string[],
    );
    expect(dialed.length).toBeGreaterThan(0);
    // The test Account service also listens on loopback; anything else there would be the Host daemon.
    const service = new Set([site.service.origin.host, site.service.relayOrigin.host]);
    const loopback = dialed
      .map((url) => new URL(url))
      .filter(
        ({ hostname, host }) => /^(127\.|localhost$|\[::1\])/.test(hostname) && !service.has(host),
      );
    expect(loopback.map(({ href }) => href)).toEqual([]);
  } finally {
    await cleanUp(
      () => app?.close(),
      () => core?.stop(),
      () => site?.dispose(),
      () => provider.close(),
      () => mcp.server.close(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
