import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { createBot } from "../../contexts/bots/src/client.ts";
import { listConnectors } from "../../contexts/connectors/src/client.ts";
import { getModelAccessOverview } from "../../contexts/model-access/src/client.ts";
import { listRoutines } from "../../contexts/routines/src/client.ts";
import { openBotSettings } from "./bot-home.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { withLocalDaemon } from "./desktop-daemon-client.ts";
import { startFakeModelProvider, type FakeModelProvider } from "./fake-model-provider.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { openBots } from "./web-shell-page.ts";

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
  await openBots(page);
  const sidebar = page.getByRole("complementary", { name: "Sidebar" });
  await sidebar.locator(`[data-slot="bot-row"][data-bot-id="${botId}"]`).click();
  const home = await openBotSettings(page, "connectors");

  const connectors = page.locator('[data-slot="bot-connectors"]');
  await home.getByRole("button", { name: "Add a connector" }).click({ timeout: 15_000 });
  const connectorDialog = page.getByRole("dialog");
  await connectorDialog.getByRole("button", { name: /^Add by URL/ }).click();
  await connectorDialog.getByLabel("Server address").fill(mcpUrl);
  await connectorDialog.getByRole("button", { name: /^Connect/ }).click();
  await connectorDialog.getByRole("button", { name: /^Allow 1 tool/ }).click();
  await expect(connectors.locator('[data-connector-id="mcp"]')).toContainText("Connected");

  await home.getByRole("button", { name: "Back to Settings" }).click();
  await openBotSettings(page, "routines");
  await home.locator('[data-slot="routine-add-button"]').click();
  await home.locator('[data-slot="routine-name-input"]').fill("Morning triage");
  await home.locator('[data-slot="routine-repeat-select"]').selectOption("cron");
  await home.locator('[data-slot="routine-cron-input"]').fill("0 9 * * 1-5");
  await home.locator('[data-slot="routine-instructions-input"]').fill("Summarize open issues.");
  await home.locator('[data-slot="routine-save-button"]').click();
  await expect(home.locator('[data-slot="routine-row"]')).toContainText("Morning triage");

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
