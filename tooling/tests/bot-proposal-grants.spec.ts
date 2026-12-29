import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test, type Browser, type Page } from "@playwright/test";

import {
  createBotResponseSchema,
  listBotsResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import {
  addMcpServerResponseSchema,
  connectConnectorTokenResponseSchema,
  startConnectorOAuthResponseSchema,
  completeConnectorOAuthResponseSchema,
  executeConnectorToolResponseSchema,
  listConnectorsResponseSchema,
} from "../../contexts/connectors/src/contract.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp } from "./core-fixture.ts";
import { connectorServerEnv, startFakeConnectorService } from "./fake-connector-service.ts";
import { startFakeModelProvider } from "./fake-model-provider.ts";

test.setTimeout(120_000);

async function withProposal(
  browser: Browser,
  page: Page,
  run: (fixture: {
    root: string;
    environment: BrowserBotEnvironment;
    github: Awaited<ReturnType<typeof startFakeConnectorService>>;
    owner: Awaited<ReturnType<BrowserBotEnvironment["owner"]>>;
    irisId: string;
    requests: string[];
    propose: (uses: object[]) => Promise<void>;
    create: () => Promise<string>;
  }) => Promise<void>,
  oauth = false,
) {
  const root = mkdtempSync("/tmp/sigo-proposal-grants-");
  const apiKey = "sk-ant-e2e-proposal-grants";
  const linear = await startFakeConnectorService({ ...(oauth && { signIn: "oauth" }), tools: [] });
  const github = await startFakeConnectorService({
    tools: [
      { name: "get_me", readOnly: true, reply: JSON.stringify({ id: 1, login: "octocat" }) },
      { name: "list_issues", readOnly: true, reply: "PAY-7 is open" },
      { name: "close_issue", readOnly: false, reply: "Closed" },
    ],
  });
  const requests: string[] = [];
  let proposal: object[] | undefined;
  const model = await startFakeModelProvider({
    validApiKeys: [apiKey],
    onAnthropicReply(reply, body) {
      requests.push(JSON.stringify(body));
      if (proposal) {
        reply.call("bot_propose_bot", {
          name: "Nova",
          summary: "Lists open issues.",
          responsibility: "Read open issues on GitHub.",
          uses: proposal,
        });
        proposal = undefined;
        return;
      }
      reply.send("The proposal is ready.");
      reply.finish();
    },
  });
  let environment: BrowserBotEnvironment | undefined;
  try {
    environment = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: join(root, "absent-core.sock"),
      env: {
        ...connectorServerEnv({ github, linear }),
        SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: model.baseUrl }),
      },
    });
    const owner = await environment.owner();
    const created = await owner("/api/bots/create", {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 5, tone: 5 },
    });
    const iris = createBotResponseSchema.parse(await created.json()).bot;
    const connected = await owner("/api/models/credentials/connect", {
      botId: iris.id,
      provider: "anthropic",
      modelId: "claude-haiku-4-5",
      apiKey,
    });
    expect(connected.ok).toBe(true);
    await environment.signIn(page);
    await page.goto(environment.botHref(iris.id), { waitUntil: "domcontentloaded" });
    const propose = async (uses: object[]) => {
      proposal = uses;
      await page.getByLabel("Message Iris").fill("Make a Bot to read open issues.");
      const send = page.getByRole("button", { name: "Send", exact: true });
      await expect(send).toBeEnabled({ timeout: 30_000 });
      await send.click();
    };
    const create = async () => {
      await page.getByRole("button", { name: /^(Create|Try again)$/ }).click({ timeout: 15_000 });
      await page.getByRole("link", { name: /Created Nova/ }).click();
      await expect(page.getByLabel("Message Nova")).toBeVisible();
      const listed = await owner("/api/bots", {});
      const { bots } = listBotsResponseSchema.parse(await listed.json());
      const nova = bots.find(({ name }) => name === "Nova");
      if (!nova) throw new Error("Expected Nova.");
      return nova.id;
    };
    await run({ root, environment, github, owner, irisId: iris.id, requests, propose, create });
  } finally {
    await cleanUp(
      () => environment?.dispose(),
      () => github.close(),
      () => linear.close(),
      () => model.close(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
}

test("Create grants the new Bot exactly the connection and level on its proposal", async ({
  browser,
  page,
}) => {
  await withProposal(
    browser,
    page,
    async ({ owner, irisId, github, requests, propose, create }) => {
      const signedIn = await owner("/api/connectors/token/connect", {
        connectorId: "github",
        token: "test-github",
        botId: irisId,
        grantLevel: "write",
      });
      const githubId = connectConnectorTokenResponseSchema.parse(await signedIn.json()).connection
        .id;
      await propose([{ connectorId: "github", level: "read" }]);
      const card = page.getByRole("region", { name: "Create Nova?" });
      await expect(card).toContainText("GitHub octocat Read only", { timeout: 15_000 });
      expect(requests[0]).toContain(githubId);
      expect(requests[0]).toContain("lowest level");
      const botId = await create();
      const listed = await owner("/api/connectors/list", { botId });
      const { grants } = listConnectorsResponseSchema.parse(await listed.json());
      expect(grants).toMatchObject([{ botId, connectionId: githubId, level: "read" }]);
      const call = async (toolName: string) => {
        const result = await owner("/api/connectors/execute", {
          botId,
          connectionId: githubId,
          toolName,
          args: {},
        });
        return executeConnectorToolResponseSchema.parse(await result.json());
      };
      expect(await call("list_issues")).toMatchObject({
        ok: true,
        text: expect.stringContaining("PAY-7"),
      });
      expect(await call("close_issue")).toMatchObject({ ok: false, code: "grant_read_only" });
      expect(github.calls).toEqual(["get_me", "list_issues"]);
    },
  );
});

test("only the approved account gets access, and a failed grant write rolls back Create", async ({
  browser,
  page,
}) => {
  await withProposal(
    browser,
    page,
    async ({ root, owner, irisId, github, requests, propose, create }) => {
      const signIn = async (token: string) => {
        const response = await owner("/api/connectors/token/connect", {
          connectorId: "github",
          token,
          botId: irisId,
          grantLevel: "write",
        });
        return connectConnectorTokenResponseSchema.parse(await response.json()).connection.id;
      };
      const first = await signIn("test-first");
      github.tools = [
        { name: "get_me", readOnly: true, reply: JSON.stringify({ id: 2, login: "other" }) },
      ];
      const second = await signIn("test-second");
      const linear = await owner("/api/connectors/token/connect", {
        connectorId: "linear",
        token: "test-linear",
        botId: irisId,
        grantLevel: "write",
      });
      const linearId = connectConnectorTokenResponseSchema.parse(await linear.json()).connection.id;
      const read = { connectorId: "github", level: "read" };
      const card = page.getByRole("region", { name: "Create Nova?" });
      const reject = async (uses: object[], error: string) => {
        const replies = page.getByText("The proposal is ready.");
        const count = await replies.count();
        await propose(uses);
        await expect(replies).toHaveCount(count + 1, { timeout: 20_000 });
        await expect(card).toHaveCount(0);
        expect(requests.at(-1)).toContain(error);
      };
      await reject([read], "Ask the owner which account");
      await reject(
        [
          { ...read, connectionId: first },
          { ...read, connectionId: second },
        ],
        "only one connection",
      );
      await propose([
        { ...read, connectionId: first },
        { connectorId: "linear", level: "write" },
      ]);
      await expect(card).toContainText("GitHub octocat Read only", { timeout: 20_000 });
      await expect(card).toContainText("Linear Read and write");
      const db = new DatabaseSync(join(root, "state", "bots.sqlite"));
      try {
        db.exec(
          "CREATE TRIGGER refuse_grants BEFORE INSERT ON conn_grants WHEN NEW.connector_key = 'linear' BEGIN SELECT RAISE(ABORT, 'refused'); END",
        );
        await card.getByRole("button", { name: "Create", exact: true }).click();
        await expect(card).toContainText("The Bot was not created");
        const bots = listBotsResponseSchema.parse(await (await owner("/api/bots", {})).json());
        expect(bots.bots.map(({ name }) => name)).toEqual(["Iris"]);
        const { grants } = listConnectorsResponseSchema.parse(
          await (await owner("/api/connectors/list", {})).json(),
        );
        expect(grants.every(({ botId }) => botId === irisId)).toBe(true);
        db.exec("DROP TRIGGER refuse_grants");
      } finally {
        db.close();
      }
      const botId = await create();
      const { grants } = listConnectorsResponseSchema.parse(
        await (await owner("/api/connectors/list", { botId })).json(),
      );
      expect(grants).toHaveLength(2);
      expect(grants).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ botId, connectionId: first, level: "read" }),
          expect.objectContaining({ botId, connectionId: linearId, level: "write" }),
        ]),
      );
    },
  );
});

test("an unknown service and a read-only URL server are refused, and a removed connection is reported", async ({
  browser,
  page,
}) => {
  await withProposal(
    browser,
    page,
    async ({ owner, irisId, github, requests, propose, create }) => {
      const added = addMcpServerResponseSchema.parse(
        await (
          await owner("/api/connectors/mcp/add", {
            serverUrl: github.url,
            signIn: { method: "none" },
            botId: irisId,
          })
        ).json(),
      );
      if (added.outcome !== "added") throw new Error("Expected a server.");
      const approved = await owner("/api/connectors/mcp/approve-drift", {
        connectionId: added.connection.id,
        expectedManifestHash: added.connection.mcpManifest?.liveManifestHash,
      });
      expect(approved.ok).toBe(true);
      const card = page.getByRole("region", { name: "Create Nova?" });
      await propose([{ connectorId: "unknown", level: "read" }]);
      await expect(page.getByText("The proposal is ready.")).toBeVisible({ timeout: 20_000 });
      await expect(card).toHaveCount(0);
      expect(requests.at(-1)).toContain("signed-in connection");
      await propose([{ connectorId: "mcp", connectionId: added.connection.id, level: "read" }]);
      await expect(page.getByText("The proposal is ready.")).toHaveCount(2, { timeout: 20_000 });
      await expect(card).toHaveCount(0);
      expect(requests.at(-1)).toContain("server added by URL");
      const response = await owner("/api/connectors/token/connect", {
        connectorId: "github",
        token: "test-github",
      });
      const githubId = connectConnectorTokenResponseSchema.parse(await response.json()).connection
        .id;
      const before = requests.length;
      await propose([
        { connectorId: "github", level: "read" },
        { connectorId: "mcp", connectionId: added.connection.id, level: "write" },
      ]);
      await expect(card).toContainText("GitHub octocat Read only", { timeout: 20_000 });
      await expect(card).toContainText(`Docs MCP ${new URL(github.url).host} Read and write`);
      expect(requests[before]).toContain(githubId);
      expect(requests[before]).not.toContain("test-github");
      expect((await owner("/api/connectors/disconnect", { connectionId: githubId })).ok).toBe(true);
      const botId = await create();
      await expect(page.getByText(/I need access to GitHub/)).toBeVisible();
      const { grants } = listConnectorsResponseSchema.parse(
        await (await owner("/api/connectors/list", { botId })).json(),
      );
      expect(grants).toMatchObject([{ botId, connectionId: added.connection.id, level: "write" }]);
    },
  );
});

test("the new Bot asks for sign-in immediately and gets the approved level after restart", async ({
  browser,
  page,
}) => {
  await withProposal(
    browser,
    page,
    async ({ environment, owner, irisId, requests, propose, create }) => {
      await propose([{ connectorId: "github", level: "read" }]);
      const proposal = page.getByRole("region", { name: "Create Nova?" });
      await expect(proposal).toContainText("GitHub Read only · Sign in after creating", {
        timeout: 20_000,
      });
      const botId = await create();
      const card = page.locator('[data-slot="connector-card"]');
      await expect(card).toContainText("Connect GitHub for Nova?");
      const bots = async () =>
        listBotsResponseSchema.parse(await (await owner("/api/bots", {})).json()).bots;
      expect((await bots()).find((bot) => bot.id === botId)?.needsYouCount).toBe(1);
      const before = requests.length;
      await environment.linked.restartHostDaemon();
      await page.goto(environment.botHref(irisId), { waitUntil: "domcontentloaded" });
      const line = page.getByRole("link", { name: /Created Nova/ });
      await expect(line).toContainText("Needs you to sign in to GitHub", { timeout: 30_000 });
      await line.click();
      await expect(card).toHaveCount(1);
      await card.getByRole("button", { name: "Connect" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Use a token instead" }).click();
      await dialog.getByLabel("Token").fill("test-github");
      await dialog.getByRole("button", { name: /^Connect/ }).click();
      await expect(page.locator('[data-slot="connector-card-line"]')).toContainText("Connected");
      const { grants } = listConnectorsResponseSchema.parse(
        await (await owner("/api/connectors/list", {})).json(),
      );
      expect(grants).toMatchObject([{ botId, level: "read" }]);
      expect((await bots()).find((bot) => bot.id === botId)?.needsYouCount).toBe(0);
      await page.goto(environment.botHref(irisId), { waitUntil: "domcontentloaded" });
      await expect(line).toContainText("Starts when you message it");
      expect(requests).toHaveLength(before);
      const reconnect = await owner("/api/connectors/token/connect", {
        connectorId: "github",
        token: "test-reconnect",
        botId,
        reconnectConnectionId: grants[0]?.connectionId,
      });
      expect(connectConnectorTokenResponseSchema.parse(await reconnect.json()).grant).toMatchObject(
        { botId, level: "read" },
      );
    },
  );
});

test("the owner can change or decline one of several sign-ins while the provider is open", async ({
  browser,
  page,
}) => {
  await withProposal(
    browser,
    page,
    async ({ environment, owner, irisId, propose, create }) => {
      await propose([
        { connectorId: "linear", level: "write" },
        { connectorId: "github", level: "read" },
      ]);
      const proposal = page.getByRole("region", { name: "Create Nova?" });
      await expect(proposal).toContainText("Linear Read and write · Sign in after creating", {
        timeout: 20_000,
      });
      const botId = await create();
      const card = page.locator('[data-slot="connector-card"]');
      const popup = page.waitForEvent("popup");
      await expect(card).toContainText("Connect Linear for Nova?");
      await card.getByRole("button", { name: "Connect" }).click();
      const consent = await popup;
      const global = startConnectorOAuthResponseSchema.parse(
        await (
          await owner("/api/connectors/oauth/start", {
            connectorId: "linear",
            returnTo: environment.origin,
          })
        ).json(),
      );
      const settings = await page.context().newPage();
      await settings.goto(global.authorizeUrl);
      const callback = new URL(
        await settings
          .getByRole("link", { name: "Allow" })
          .evaluate((link: HTMLAnchorElement) => link.href),
      );
      await settings.close();
      const signedIn = await owner("/api/connectors/oauth/complete", {
        state: global.state,
        code: callback.searchParams.get("code"),
        issuer: callback.searchParams.get("iss"),
      });
      const connectionId = completeConnectorOAuthResponseSchema.parse(await signedIn.json())
        .connection.id;
      expect(
        (await owner("/api/connectors/grants/set", { botId, connectionId, level: "read" })).ok,
      ).toBe(true);
      await expect(card).toContainText("Connect GitHub for Nova?");
      const late = new URL(
        await consent
          .getByRole("link", { name: "Allow" })
          .evaluate((link: HTMLAnchorElement) => link.href),
      );
      const returned = await owner("/api/connectors/oauth/complete", {
        state: late.searchParams.get("state"),
        code: late.searchParams.get("code"),
        issuer: late.searchParams.get("iss"),
      });
      expect(returned.ok).toBe(true);
      await consent.close();
      const grants = async () =>
        listConnectorsResponseSchema.parse(await (await owner("/api/connectors/list", {})).json())
          .grants;
      expect(await grants()).toMatchObject([{ botId, connectionId, level: "read" }]);
      await page.goto(environment.botHref(irisId), { waitUntil: "domcontentloaded" });
      const line = page.getByRole("link", { name: /Created Nova/ });
      await expect(line).toContainText("Needs you to sign in to GitHub", { timeout: 15_000 });
      await line.click();
      await card.getByRole("button", { name: "Not now" }).click();
      await expect(card).toHaveCount(0);
      await page.goto(environment.botHref(irisId), { waitUntil: "domcontentloaded" });
      await expect(line).toContainText("Starts when you message it");
      expect(await grants()).toMatchObject([{ botId, connectionId, level: "read" }]);
    },
    true,
  );
});

test("a sign-in made in Settings can be used at the approved level", async ({ browser, page }) => {
  await withProposal(browser, page, async ({ owner, propose, create }) => {
    await propose([{ connectorId: "github", level: "read" }]);
    const botId = await create();
    const signedIn = await owner("/api/connectors/token/connect", {
      connectorId: "github",
      token: "test-github",
    });
    const connectionId = connectConnectorTokenResponseSchema.parse(await signedIn.json()).connection
      .id;
    const card = page.locator('[data-slot="connector-card"]');
    await card.getByRole("button", { name: "Connect" }).click();
    await expect(page.locator('[data-slot="connector-card-line"]')).toContainText("Connected");
    const { grants } = listConnectorsResponseSchema.parse(
      await (await owner("/api/connectors/list", {})).json(),
    );
    expect(grants).toMatchObject([{ botId, connectionId, level: "read" }]);
  });
});
