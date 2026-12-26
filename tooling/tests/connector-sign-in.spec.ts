import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createBotResponseSchema } from "../../contexts/bots/src/contract.ts";
import {
  disconnectConnectorResponseSchema,
  executeConnectorToolResponseSchema,
  listConnectorsResponseSchema,
} from "../../contexts/connectors/src/contract.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import {
  connectorServerEnv,
  startFakeConnectorService,
  type FakeConnectorService,
} from "./fake-connector-service.ts";

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .map((name) => join(directory, name))
    .filter((path) => statSync(path, { throwIfNoEntry: false })?.isFile());
}

/** Files under `directory` that hold one of `secrets`. */
function leaks(directory: string, secrets: readonly string[]): string[] {
  return filesUnder(directory).filter((path) => {
    const bytes = readFileSync(path);
    return secrets.some((secret) => bytes.includes(secret));
  });
}

test("the owner signs in to Linear from a Bot through the account service (SIGO-1356)", async ({
  browser,
  page,
}) => {
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-connector-sign-in-");
  let linear: FakeConnectorService | undefined;
  let wiki: FakeConnectorService | undefined;
  let environment: BrowserBotEnvironment | undefined;
  try {
    linear = await startFakeConnectorService({
      signIn: "oauth",
      tools: [{ name: "list_issues", readOnly: true, reply: "PAY-7 is open" }],
    });
    wiki = await startFakeConnectorService({
      signIn: "oauth",
      tools: [{ name: "search_pages", readOnly: true, reply: "Payments runbook" }],
    });
    environment = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: join(root, "absent-core.sock"),
      env: connectorServerEnv({ linear }),
    });
    const owner = await environment.owner();
    const created = await owner("/api/bots/create", {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 5, tone: 5 },
    });
    const botId = createBotResponseSchema.parse(await created.json()).bot.id;
    const connectors = async () =>
      listConnectorsResponseSchema.parse(await (await owner("/api/connectors/list", {})).json());

    await page.setViewportSize({ width: 1280, height: 1440 });
    await environment.signIn(page);
    await page.goto(environment.botHref(botId), { waitUntil: "domcontentloaded" });
    await page.locator('[data-slot="bot-home-toggle"]').click();
    const panel = page.locator('[data-slot="bot-home-panel"]');
    const row = panel.locator('[data-slot="settings-connector-row"][data-connector-id="linear"]');
    await panel.getByRole("tab", { name: "Settings" }).click();
    await row.getByRole("button", { name: "Connect" }).click();
    await row.getByRole("button", { name: "Connect with Linear" }).click();

    // The page of the service. Denying it connects nothing.
    await expect(page.getByRole("heading", { name: "Sigo wants to use Fake Linear" })).toBeVisible({
      timeout: 20_000,
    });
    await page.getByRole("link", { name: "Deny" }).click();
    await expect(page.getByRole("heading", { name: "Linear is not connected" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("alert")).toContainText("The sign-in was cancelled.");
    expect(new URL(page.url()).hash).toBe("");
    expect((await connectors()).connections).toEqual([]);

    await page.getByRole("button", { name: "Try again" }).click();
    const allow = page.getByRole("link", { name: "Allow" });
    // The browser goes through the callback of the account service, not a port of the computer.
    expect(new URL((await allow.getAttribute("href")) ?? "").origin).toBe(
      environment.linked.site.service.origin.origin,
    );
    await allow.click();
    await page.waitForURL((url) => url.pathname.endsWith(`/bots/${botId}`), { timeout: 20_000 });
    await expect(page.getByText("Connected Linear")).toBeVisible();

    const { connections, grants } = await connectors();
    expect(connections.map(({ connectorId, status }) => [connectorId, status])).toEqual([
      ["linear", "active"],
    ]);
    expect(grants.map((grant) => [grant.botId, grant.level])).toEqual([[botId, "write"]]);
    // Both attempts used one registration.
    expect(linear.signIn?.registrations).toHaveLength(1);

    await panel.getByRole("tab", { name: "Settings" }).click();
    await expect(row).toContainText("Connected · Read and write", { timeout: 15_000 });

    const connectionId = connections[0]?.id;
    const listIssues = async () => {
      const call = { botId, connectionId, toolName: "list_issues", args: {} };
      const called = await owner("/api/connectors/execute", call);
      return executeConnectorToolResponseSchema.parse(await called.json());
    };
    const result = await listIssues();
    expect(result.ok && result.text).toContain("PAY-7 is open");
    expect(linear.calls).toEqual(["list_issues"]);

    // The service ends the token early. The computer renews the sign-in without the owner.
    linear.signIn?.expireAccessTokens();
    expect((await listIssues()).ok).toBe(true);
    expect(linear.signIn?.refreshes).toBe(1);

    // A server that the owner adds by its address signs in the same way, and waits for the review
    // (SIGO-1361).
    const servers = panel.locator('[data-slot="remote-mcp-servers"]');
    await servers.locator('[data-slot="mcp-add-toggle"]').click();
    await servers.locator('[data-slot="mcp-url-input"]').fill(wiki.url);
    await servers.locator('[data-slot="mcp-connect-button"]').click();
    await allow.click({ timeout: 20_000 });
    await page.waitForURL((url) => url.pathname.endsWith(`/bots/${botId}`), { timeout: 20_000 });
    await expect(page.getByText("Signed in to Docs MCP. Review its tools")).toBeVisible();
    await panel.getByRole("tab", { name: "Settings" }).click();
    const added = servers.locator('[data-slot="mcp-connection-row"]');
    await expect(added).toContainText("The Bot cannot use them yet.", { timeout: 15_000 });
    await added.locator('[data-slot="mcp-approve-drift-button"]').click();
    await expect(added).toHaveAttribute("data-has-drift", "false", { timeout: 10_000 });
    const server = (await connectors()).connections.find(({ kind }) => kind === "owner_added");
    expect(server).toMatchObject({ status: "active", serverUrl: wiki.url });

    // No code or token is readable: not in the state of the computer, and not at the account
    // service and the Relay, which keep their storage under the same root.
    const secrets = [...(linear.signIn?.secrets ?? []), ...(wiki.signIn?.secrets ?? [])];
    expect(secrets.length).toBeGreaterThanOrEqual(7);
    expect(filesUnder(root).length).toBeGreaterThan(5);
    expect(leaks(root, secrets)).toEqual([]);

    // Disconnecting revokes the refresh token and the access token.
    const ended = await owner("/api/connectors/disconnect", { connectionId });
    expect(disconnectConnectorResponseSchema.parse(await ended.json())).toEqual({
      connectionId,
      endedGrants: [expect.objectContaining({ botId, level: "write" })],
    });
    expect(linear.signIn?.revocations).toHaveLength(2);
    expect((await connectors()).connections.map(({ id }) => id)).toEqual([server?.id]);
  } finally {
    await environment?.dispose();
    await linear?.close();
    await wiki?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the owner signs in to GitHub from a Bot with a code (SIGO-1367)", async ({
  browser,
  page,
}) => {
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-connector-device-");
  let github: FakeConnectorService | undefined;
  let environment: BrowserBotEnvironment | undefined;
  try {
    github = await startFakeConnectorService({
      signIn: "device_code",
      tools: [
        { name: "get_me", readOnly: true, reply: JSON.stringify({ id: 314, login: "zio-314" }) },
        { name: "list_issues", readOnly: true, reply: "#42 is open" },
      ],
    });
    environment = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: join(root, "absent-core.sock"),
      env: connectorServerEnv({ github }),
    });
    const owner = await environment.owner();
    const created = await owner("/api/bots/create", {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 5, tone: 5 },
    });
    const botId = createBotResponseSchema.parse(await created.json()).bot.id;

    await page.setViewportSize({ width: 1280, height: 1440 });
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await environment.signIn(page);
    await page.goto(environment.botHref(botId), { waitUntil: "domcontentloaded" });
    await page.locator('[data-slot="bot-home-toggle"]').click();
    const panel = page.locator('[data-slot="bot-home-panel"]');
    const row = panel.locator('[data-slot="settings-connector-row"][data-connector-id="github"]');
    await panel.getByRole("tab", { name: "Settings" }).click();
    await row.getByRole("button", { name: "Connect" }).click();
    await row.getByRole("button", { name: "Connect with GitHub" }).click();

    const dialog = page.getByRole("dialog", { name: "Connect GitHub" });
    const code = dialog.getByLabel("Code for GitHub");
    await expect(code).toHaveText("WDJB-0001", { timeout: 20_000 });
    const opened = page.context().waitForEvent("page");
    await dialog.getByRole("button", { name: "Copy and open GitHub" }).click();
    const service = await opened;
    await expect(dialog.getByText("Waiting for GitHub…")).toBeVisible();
    await page.bringToFront();
    // As the owner pastes it.
    await service
      .getByLabel("Code")
      .fill(await page.evaluate(() => navigator.clipboard.readText()));
    await service.getByRole("button", { name: "Authorize Sigo" }).click();
    await expect(service.getByRole("heading", { name: "Your device is connected" })).toBeVisible();

    // Signed in, and not installed on any repository yet.
    const choice = page.getByRole("dialog", { name: "Choose repositories on GitHub" });
    await expect(choice).toBeVisible({ timeout: 20_000 });
    await expect(row).toContainText("zio-314 · Read and write", { timeout: 15_000 });
    const installing = page.context().waitForEvent("page");
    await choice.getByRole("button", { name: "Choose repositories" }).click();
    await (await installing).getByRole("button", { name: "Install" }).click();

    await expect(choice).toBeHidden({ timeout: 20_000 });
    await expect(row).toContainText("zio-314 · Read and write", { timeout: 15_000 });
    const { connections } = listConnectorsResponseSchema.parse(
      await (await owner("/api/connectors/list", {})).json(),
    );
    expect(connections.map(({ connectorId, status }) => [connectorId, status])).toEqual([
      ["github", "active"],
    ]);
    const called = await owner("/api/connectors/execute", {
      botId,
      connectionId: connections[0]?.id,
      toolName: "list_issues",
      args: {},
    });
    const result = executeConnectorToolResponseSchema.parse(await called.json());
    expect(result.ok && result.text).toContain("#42 is open");

    // Neither the device code nor a token is readable in the state of the computer, the account
    // service, or the Relay.
    const secrets = github.signIn?.secrets ?? [];
    expect(secrets).toHaveLength(3);
    expect(leaks(root, secrets)).toEqual([]);
  } finally {
    await environment?.dispose();
    await github?.close();
    rmSync(root, { recursive: true, force: true });
  }
});
