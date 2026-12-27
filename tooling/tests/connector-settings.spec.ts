import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createBotResponseSchema } from "../../contexts/bots/src/contract.ts";
import { parseOAuthCallbackFragment } from "../../contexts/connectors/src/client.ts";
import {
  executeConnectorToolResponseSchema,
  listConnectorsResponseSchema,
  startConnectorOAuthResponseSchema,
} from "../../contexts/connectors/src/contract.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import {
  connectorServerEnv,
  startFakeConnectorService,
  type FakeConnectorService,
} from "./fake-connector-service.ts";

// Settings > Connectors (DeskConnectors board, decision 0218): sign in again, disconnect a sign-in that two
// Bots use, remove a server that was added by URL, and what the page says while the computer is away.
test("Settings signs in to a connector again and ends it for every Bot (SIGO-1364)", async ({
  browser,
  page,
}) => {
  test.setTimeout(150_000);
  const root = mkdtempSync("/tmp/sigo-connector-settings-");
  const fakes: FakeConnectorService[] = [];
  let environment: BrowserBotEnvironment | undefined;
  try {
    const linear = await startFakeConnectorService({
      signIn: "oauth",
      tools: [{ name: "list_issues", readOnly: true, reply: "PAY-7 is open" }],
    });
    const docs = await startFakeConnectorService({
      tools: [{ name: "search_docs", readOnly: true, reply: "Found ADR-0072" }],
    });
    fakes.push(linear, docs);
    const { signIn } = linear;
    if (!signIn) throw new Error("The fake service has no sign-in.");
    environment = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: join(root, "absent-core.sock"),
      env: connectorServerEnv({ linear }),
    });
    const { origin } = environment;
    const owner = await environment.owner();
    const post = async (path: string, body: unknown): Promise<unknown> => {
      const response = await owner(`/api/${path}`, body);
      expect(response.status, path).toBe(200);
      return response.json();
    };
    const createBot = async (name: string) =>
      createBotResponseSchema.parse(
        await post("bots/create", { name, preset: "blank", avatar: { seed: 5, tone: 5 } }),
      ).bot.id;
    const irisId = await createBot("Iris");
    const novaId = await createBot("Nova");
    const listed = async () =>
      listConnectorsResponseSchema.parse(await post("connectors/list", {}));

    // Iris signs in to Linear and Nova uses the same sign-in; Iris also has a server by its address.
    const started = startConnectorOAuthResponseSchema.parse(
      await post("connectors/oauth/start", {
        connectorId: "linear",
        returnTo: `${origin}/oauth/callback`,
        botId: irisId,
      }),
    );
    const consent = await (await fetch(started.authorizeUrl)).text();
    const allowed = /href="([^"]+)">Allow/.exec(consent)?.[1]?.replaceAll("&amp;", "&") ?? "";
    await post(
      "connectors/oauth/complete",
      parseOAuthCallbackFragment(new URL(allowed).search.slice(1)),
    );
    const linearId = (await listed()).connections[0]?.id ?? "";
    await post("connectors/grants/set", { botId: novaId, connectionId: linearId, level: "read" });
    await post("connectors/mcp/add", {
      serverUrl: docs.url,
      signIn: { method: "none" },
      botId: irisId,
    });

    // The service ends the sign-in, and a Bot meets that.
    signIn.endSignIns();
    executeConnectorToolResponseSchema.parse(
      await post("connectors/execute", {
        botId: irisId,
        connectionId: linearId,
        toolName: "list_issues",
        args: {},
      }),
    );

    await page.setViewportSize({ width: 1280, height: 1000 });
    await environment.signIn(page);
    await page.goto(environment.settingsHref("connectors"), { waitUntil: "domcontentloaded" });
    const settings = page.locator('[data-slot="connectors-settings-page"]');
    const linearRow = settings.getByRole("group", { name: /^Linear/ });
    await expect(linearRow).toContainText("Sign-in expired", { timeout: 20_000 });
    await expect(linearRow).toContainText("IrisRead and write");
    await expect(linearRow).toContainText("NovaRead only");

    // Reconnect keeps the connection and what each Bot may do.
    const popup = page.waitForEvent("popup");
    await linearRow.getByRole("button", { name: /^Reconnect Linear/ }).click();
    await (await popup).getByRole("link", { name: "Allow" }).click();
    await expect(page.locator('[data-slot="connector-dialog"]')).toHaveCount(0, {
      timeout: 20_000,
    });
    await expect(linearRow).toContainText("Connected");
    expect((await listed()).connections.find(({ id }) => id === linearId)?.status).toBe("active");

    // The tools of the new server wait for the owner, who can read them from here too.
    const serverRow = settings.getByRole("group", { name: /^Docs MCP/ });
    await expect(serverRow).toContainText("Not reviewed");
    await serverRow.getByRole("button", { name: /^Review Docs MCP/ }).click();
    await page.getByRole("button", { name: /^Allow 1 tool/ }).click({ timeout: 15_000 });
    await expect(serverRow).toContainText("Connected", { timeout: 10_000 });

    // The question names both Bots. Cancel changes nothing and gives the keyboard back.
    const more = linearRow.getByRole("button", { name: /^More for Linear/ });
    const question = page.getByRole("alertdialog", { name: "Disconnect Linear?" });
    await more.click();
    await page.getByRole("menuitem", { name: "Disconnect…" }).click();
    const losing = question.getByRole("list", { name: "Bots that lose it" }).getByRole("listitem");
    await expect(losing).toHaveText(["IrisRead and write", "NovaRead only"]);
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toHaveCount(0);
    await expect(more).toBeFocused();
    expect((await listed()).connections).toHaveLength(2);

    // The service does not confirm the end: the sign-in is gone here all the same.
    signIn.revocationFails = true;
    await more.click();
    await page.getByRole("menuitem", { name: "Disconnect…" }).click();
    await question.getByRole("button", { name: /^Disconnect/ }).click();
    const leftover = settings.locator('[data-slot="connectors-leftover"]');
    await expect(leftover).toContainText("Linear is disconnected", { timeout: 20_000 });
    await expect(leftover).toContainText("Linear did not confirm that the sign-in ended.");
    await expect(leftover.getByRole("link", { name: "Open Linear" })).toHaveAttribute(
      "href",
      /^https:\/\/linear\.app\//,
    );
    await expect(linearRow).toHaveCount(0);
    const after = await listed();
    expect(after.connections.map(({ kind }) => kind)).toEqual(["owner_added"]);
    expect(after.grants.filter(({ connectionId }) => connectionId === linearId)).toEqual([]);
    await leftover.getByRole("button", { name: "Dismiss" }).click();
    await expect(leftover).toHaveCount(0);

    // Neither Bot has it. The name of a Bot leads to its settings.
    const connectors = page.locator('[data-slot="bot-connectors"]');
    await serverRow.getByRole("link", { name: /^Iris/ }).click();
    await expect(connectors).toBeVisible({ timeout: 15_000 });
    await expect(settings).toHaveCount(0);
    await expect(connectors.locator('[data-connector-id="mcp"]')).toBeVisible();
    await expect(connectors.locator('[data-connector-id="linear"]')).toHaveCount(0);
    expect(new URL(page.url()).searchParams.has("connectors")).toBe(false);
    await page.goto(`${environment.botHref(novaId)}&connectors=show`);
    await expect(connectors).toContainText("With a connector, Nova can read", { timeout: 15_000 });
    await expect(connectors.locator('[data-connector-id="linear"]')).toHaveCount(0);

    // While the computer is away its rows stay, and nothing can be pressed.
    await page.goto(environment.settingsHref("connectors"), { waitUntil: "domcontentloaded" });
    await expect(serverRow).toContainText("Connected", { timeout: 15_000 });
    await environment.linked.hostDaemon.stop();
    const away = settings.locator('[data-slot="connectors-away"]');
    await page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));
    await expect(serverRow).toContainText("Computer offline", { timeout: 45_000 });
    await expect(serverRow.getByRole("button")).toHaveCount(0);
    await expect(away.getByRole("button", { name: "Try again" })).toBeVisible();
    await environment.linked.restartHostDaemon();
    await expect(async () => {
      if (await away.isVisible())
        await away.getByRole("button", { name: "Try again" }).click({ timeout: 2_000 });
      await expect(serverRow).toContainText("Connected", { timeout: 5_000 });
    }).toPass({ timeout: 45_000 });

    // A server that was added by URL is removed here. Then the page asks which Bot needs a connector.
    await serverRow.getByRole("button", { name: /^More for Docs MCP/ }).click();
    await page.getByRole("menuitem", { name: "Disconnect…" }).click();
    const removal = page.getByRole("alertdialog", { name: "Disconnect Docs MCP?" });
    await expect(removal).toContainText("Its address, its tools and its token are deleted");
    await removal.getByRole("button", { name: /^Disconnect/ }).press("ControlOrMeta+Enter");
    await expect(settings.getByRole("heading", { name: "No connectors yet" })).toBeVisible({
      timeout: 15_000,
    });
    expect(await listed()).toMatchObject({ connections: [], grants: [] });
    await settings.getByRole("link", { name: /^Nova/ }).click();
    await expect(page.locator('[data-slot="connector-dialog"][data-step="catalog"]')).toBeVisible({
      timeout: 15_000,
    });
  } finally {
    await environment?.dispose();
    await Promise.all(fakes.map((fake) => fake.close()));
    rmSync(root, { recursive: true, force: true });
  }
});
