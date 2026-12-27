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

test("the owner signs in to Linear from a Bot, and another Bot uses it with one press (SIGO-1356, SIGO-1362)", async ({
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
    const createBot = async (name: string) => {
      const created = await owner("/api/bots/create", {
        name,
        preset: "blank",
        avatar: { seed: 5, tone: 5 },
      });
      return createBotResponseSchema.parse(await created.json()).bot.id;
    };
    const botId = await createBot("Iris");
    const novaId = await createBot("Nova");
    const connectors = async () =>
      listConnectorsResponseSchema.parse(await (await owner("/api/connectors/list", {})).json());

    await page.setViewportSize({ width: 1280, height: 1440 });
    await environment.signIn(page);
    await page.goto(environment.botHref(botId), { waitUntil: "domcontentloaded" });
    await page.locator('[data-slot="bot-home-toggle"]').click();
    const panel = page.locator('[data-slot="bot-home-panel"]');
    const row = panel.locator('[data-slot="connector-row"][data-connector-id="linear"]');
    const dialog = page.getByRole("dialog");
    await panel.getByRole("tab", { name: "Settings" }).click();
    await panel.getByRole("button", { name: "Add a connector" }).click({ timeout: 15_000 });
    await expect(dialog.getByLabel("Search services")).toBeFocused();

    // The page of the service opens beside the dialog. Denying it connects nothing.
    const refused = page.waitForEvent("popup");
    await dialog.getByRole("button", { name: "Connect Linear" }).click();
    const refusal = await refused;
    await expect(dialog.getByText("Waiting for Linear…")).toBeVisible();
    await expect(
      refusal.getByRole("heading", { name: "Sigo wants to use Fake Linear" }),
    ).toBeVisible({ timeout: 20_000 });
    // The page of another site cannot reach the one that opened it.
    expect(await refusal.evaluate(() => window.opener === null)).toBe(true);
    await refusal.getByRole("link", { name: "Deny" }).click();
    await expect(dialog.getByRole("heading", { name: "Linear is not connected" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(dialog).toContainText("The sign-in was cancelled. Nothing was changed.");
    expect((await connectors()).connections).toEqual([]);

    const again = page.waitForEvent("popup");
    await dialog.getByRole("button", { name: "Try again" }).click();
    const consent = await again;
    const allow = consent.getByRole("link", { name: "Allow" });
    // The browser goes through the callback of the account service, not a port of the computer.
    expect(new URL((await allow.getAttribute("href")) ?? "").origin).toBe(
      environment.linked.site.service.origin.origin,
    );
    await allow.click();
    // The dialog closes by itself, and nobody has to go back to the settings.
    await expect(dialog).toHaveCount(0, { timeout: 20_000 });
    await expect(row).toContainText("Connected");
    await expect(row.locator('[data-slot="connector-level"]')).toHaveText("Read and write");
    expect(new URL(page.url()).pathname.endsWith(`/bots/${botId}`)).toBe(true);

    const { connections, grants } = await connectors();
    expect(connections.map(({ connectorId, status }) => [connectorId, status])).toEqual([
      ["linear", "active"],
    ]);
    expect(grants.map((grant) => [grant.botId, grant.level])).toEqual([[botId, "write"]]);
    // Both attempts used one registration.
    expect(linear.signIn?.registrations).toHaveLength(1);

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
    await panel.getByRole("button", { name: "Add a connector" }).click();
    await dialog.getByRole("button", { name: /^Add by URL/ }).click();
    await dialog.getByLabel("Server address").fill(wiki.url);
    const asked = page.waitForEvent("popup");
    await dialog.getByRole("button", { name: /^Connect/ }).click();
    await (await asked).getByRole("link", { name: "Allow" }).click({ timeout: 20_000 });
    await expect(dialog.getByRole("heading", { name: /^Let Iris use/ })).toBeVisible({
      timeout: 20_000,
    });
    const added = panel.locator('[data-slot="connector-row"][data-connector-id="mcp"]');
    await expect(added).toHaveAttribute("data-state", "unreviewed");
    await dialog.getByRole("button", { name: /^Allow 1 tool/ }).click();
    await expect(added).toHaveAttribute("data-state", "connected", { timeout: 10_000 });
    const server = (await connectors()).connections.find(({ kind }) => kind === "owner_added");
    expect(server).toMatchObject({ status: "active", serverUrl: wiki.url });

    // Another Bot of the computer uses the same sign-in: one press, and no page of the service.
    await page.goto(environment.botHref(novaId), { waitUntil: "domcontentloaded" });
    await panel.getByRole("tab", { name: "Settings" }).click();
    await panel.getByRole("button", { name: "Add a connector" }).click({ timeout: 15_000 });
    const known = dialog.getByRole("region", { name: /^Already on / });
    await expect(known).toContainText("used by Iris");
    await known.getByRole("button", { name: "Turn on Linear" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toContainText("Connected");
    expect(page.context().pages()).toHaveLength(1);

    // The level holds at once and over a reload.
    const level = row.locator('[data-slot="connector-level"]');
    await level.click();
    await page.getByRole("menuitemradio", { name: /^Read only/ }).click();
    await expect(level).toHaveText("Read only");
    const levels = async () =>
      Object.fromEntries(
        (await connectors()).grants
          .filter((grant) => grant.connectionId === connectionId)
          .map((grant) => [grant.botId, grant.level]),
      );
    await expect.poll(levels).toEqual({ [botId]: "write", [novaId]: "read" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await panel.getByRole("tab", { name: "Settings" }).click();
    await expect(level).toHaveText("Read only", { timeout: 15_000 });

    // Turn off is for this Bot only and can be taken back.
    await level.click();
    await page.getByRole("menuitem", { name: /^Turn off/ }).click();
    await expect(row).toHaveAttribute("data-state", "off");
    await expect(row).toContainText("Only for Nova.");
    await expect.poll(levels).toEqual({ [botId]: "write", [novaId]: "off" });
    await row.getByRole("button", { name: "Undo Linear" }).click();
    await expect.poll(levels).toEqual({ [botId]: "write", [novaId]: "read" });
    expect(linear.signIn?.registrations).toHaveLength(1);

    // No code or token is readable: not in the state of the computer, and not at the account
    // service and the Relay, which keep their storage under the same root.
    const secrets = [...(linear.signIn?.secrets ?? []), ...(wiki.signIn?.secrets ?? [])];
    expect(secrets.length).toBeGreaterThanOrEqual(7);
    expect(filesUnder(root).length).toBeGreaterThan(5);
    expect(leaks(root, secrets)).toEqual([]);

    // Disconnecting revokes the refresh token and the access token.
    const ended = await owner("/api/connectors/disconnect", { connectionId });
    const { endedGrants } = disconnectConnectorResponseSchema.parse(await ended.json());
    expect(Object.fromEntries(endedGrants.map((grant) => [grant.botId, grant.level]))).toEqual({
      [botId]: "write",
      [novaId]: "read",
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
    const row = panel.locator('[data-slot="connector-row"][data-connector-id="github"]');
    await panel.getByRole("tab", { name: "Settings" }).click();
    await panel.getByRole("button", { name: "Add a connector" }).click({ timeout: 15_000 });
    await page.getByRole("dialog").getByRole("button", { name: "Connect GitHub" }).click();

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
    await expect(row).toContainText("zio-314 · Connected", { timeout: 15_000 });
    const installing = page.context().waitForEvent("page");
    await choice.getByRole("button", { name: "Choose repositories" }).click();
    await (await installing).getByRole("button", { name: "Install" }).click();

    await expect(choice).toBeHidden({ timeout: 20_000 });
    // The way back to that choice stays in the menu of the connection.
    await row.locator('[data-slot="connector-level"]').click();
    const back = page.context().waitForEvent("page");
    await page.getByRole("menuitem", { name: "Choose repositories…" }).click();
    expect(new URL((await back).url()).pathname).toBe("/apps/sigoai/installations/new");
    await expect(row).toContainText("zio-314 · Connected", { timeout: 15_000 });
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
