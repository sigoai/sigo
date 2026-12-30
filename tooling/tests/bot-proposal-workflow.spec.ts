import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import {
  createBotResponseSchema,
  listBotsResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import { listConnectorsResponseSchema } from "../../contexts/connectors/src/contract.ts";
import { modelAccessOverviewResponseSchema } from "../../contexts/model-access/src/contract.ts";
import { listRoutinesResponseSchema } from "../../contexts/routines/src/contract.ts";
import { formatRoutineTrigger } from "../../contexts/routines/src/headless/index.ts";
import { listSkillsResponseSchema } from "../../contexts/skills/src/contract.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { installScriptedCodingAgent } from "./fake-coding-agent.ts";
import { connectorServerEnv, startFakeConnectorService } from "./fake-connector-service.ts";
import { startFakeModelProvider } from "./fake-model-provider.ts";
import type { LocalOwnerFetch } from "./local-environment.ts";
import { SKILL_API_PATHS } from "./proto-backend/test-paths.ts";
import { fetchRoutineDetail } from "./rust-routines-fixture.ts";

const report = "PAY-7 is still open.";
const summary = "Reports open issues on GitHub and Linear.";
const job =
  "Review the open issues in Atlas on GitHub and Linear. Use the release checklist and report what remains.";

async function focusByTab(page: Page, target: Locator) {
  for (let count = 0; count < 40; count++) {
    if (
      await target.evaluate((element) => element === document.activeElement, undefined, {
        timeout: 3_000,
      })
    )
      return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

async function createByKeyboard(page: Page, card: Locator) {
  const model = card.getByRole("button", { name: "Model: Claude Code" });
  await focusByTab(page, model);
  await page.keyboard.press("Enter");
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitemradio", { name: /Codex/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card.getByRole("button", { name: "Model: Codex" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(card.getByRole("button", { name: "Create", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
}

async function checkRollback(root: string, owner: LocalOwnerFetch, irisId: string, card: Locator) {
  const state = join(root, "state");
  const botFolders = () => readdirSync(join(state, "bots")).sort();
  const before = botFolders();
  using database = new DatabaseSync(join(state, "bots.sqlite"));
  // Fail one write at a time. Observe the public lists, the same open card and the files
  // left on disk. The final failure happens after all the other resources have been written.
  for (const write of [
    "INSERT ON bot_bots",
    "INSERT ON bot_conversation_items",
    "INSERT ON routine_routines",
    "INSERT ON model_bot_models",
    "INSERT ON conn_grants",
    "INSERT ON conn_proposal_grants",
    "INSERT ON bot_decision_cards",
    "INSERT ON skill_bot_bindings",
    "UPDATE ON bot_decision_cards WHEN NEW.status = 'answered'",
  ]) {
    await test.step(write, async () => {
      database.exec(
        `CREATE TRIGGER reject_creation BEFORE ${write} BEGIN SELECT RAISE(ABORT, 'test failure'); END`,
      );
      try {
        await card.getByRole("button", { name: /^(Create|Try again)$/ }).click();
        await expect(card.getByRole("button", { name: "Creating…" })).toBeVisible();
        await expect(card).toContainText("The Bot was not created");
        await expect(card.getByRole("button", { name: "Try again" })).toBeEnabled();
        const bots = listBotsResponseSchema.parse(await (await owner("/api/bots", {})).json());
        expect(bots.bots.map(({ name }) => name)).toEqual(["Iris"]);
        const routines = listRoutinesResponseSchema.parse(
          await (await owner("/api/routines", {})).json(),
        );
        expect(routines.routines).toEqual([]);
        const connectors = listConnectorsResponseSchema.parse(
          await (await owner("/api/connectors/list", {})).json(),
        );
        expect(connectors.grants).toMatchObject([{ botId: irisId, level: "write" }]);
        expect(botFolders()).toEqual(before);
      } finally {
        database.exec("DROP TRIGGER reject_creation");
      }
    });
  }
}

async function verifyBot(owner: LocalOwnerFetch, botId: string, due: Date) {
  const overview = modelAccessOverviewResponseSchema.parse(
    await (await owner("/api/models/overview", { botId })).json(),
  );
  expect(overview.botModel?.brain).toMatchObject({ cliKind: "codex" });
  const skills = listSkillsResponseSchema.parse(
    await (await owner(SKILL_API_PATHS.list, { botId })).json(),
  );
  expect(skills.skills.filter((skill) => skill.enabledForBot).map((skill) => skill.slug)).toEqual([
    "release-checklist",
  ]);
  const { routines } = listRoutinesResponseSchema.parse(
    await (await owner("/api/routines", {})).json(),
  );
  expect(routines).toHaveLength(1);
  expect(routines[0]).toMatchObject({ botId, nextRunAt: due.getTime() });
  return routines[0]!.id;
}

async function workflow(browser: Browser, page: Page, failWrites: boolean) {
  page.setDefaultTimeout(12_000);
  const root = mkdtempSync("/tmp/sigo-proposal-workflow-");
  const apiKey = "sk-ant-e2e-workflow";
  const github = await startFakeConnectorService({
    tools: [{ name: "get_me", readOnly: true, reply: JSON.stringify({ id: 1, login: "octocat" }) }],
  });
  const linear = await startFakeConnectorService({ tools: [] });
  const requests: string[] = [];
  const due = new Date(Math.ceil((Date.now() + 70_000) / 60_000) * 60_000);
  const trigger = {
    kind: "schedule",
    scheduleKind: "cron",
    cron: `${due.getUTCMinutes()} ${due.getUTCHours()} * * *`,
    timezone: "UTC",
  } as const;
  const model = await startFakeModelProvider({
    validApiKeys: [apiKey],
    onAnthropicReply(reply, body) {
      requests.push(JSON.stringify(body));
      if (requests.length === 1) {
        reply.call("bot_ask_owner", { question: "Which project?", options: ["Atlas", "Boreal"] });
      } else if (requests.length === 3) {
        reply.call("bot_propose_bot", {
          name: "Nova",
          summary,
          responsibility: job,
          start: { kind: "routine", trigger },
          uses: [
            { connectorId: "linear", level: "read" },
            { connectorId: "github", level: "read" },
          ],
          skills: ["release-checklist"],
          modelId: "claude-code",
        });
      } else {
        reply.send(requests.length === 2 ? "Choose the project." : "The proposal is ready.");
        reply.finish();
      }
    },
  });
  const core = await startCore(join(root, "core"), "proposal-workflow");
  const peer = await browser.newContext();
  let environment: BrowserBotEnvironment | undefined;
  try {
    installScriptedCodingAgent(root);
    const bin = join(root, "scripted-agent-bin");
    writeFileSync(join(bin, "claude"), "#!/bin/sh\necho 'claude 1.0.0'\n", { mode: 0o755 });
    writeFileSync(
      join(bin, "codex"),
      `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
cat >/dev/null
echo '{"type":"item.completed","item":{"type":"agent_message","text":"${report}"}}'
echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
`,
    );
    environment = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
      env: {
        ...connectorServerEnv({ github, linear }),
        SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: model.baseUrl }),
      },
    });
    const owner = await environment.owner();
    expect((await owner("/api/models/cli/detect", {})).ok).toBe(true);
    const iris = createBotResponseSchema.parse(
      await (
        await owner("/api/bots/create", {
          name: "Iris",
          preset: "blank",
          avatar: { seed: 5, tone: 5 },
        })
      ).json(),
    ).bot;
    expect(
      (
        await owner("/api/models/credentials/connect", {
          botId: iris.id,
          provider: "anthropic",
          modelId: "claude-haiku-4-5",
          apiKey,
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await owner("/api/connectors/token/connect", {
          connectorId: "linear",
          token: "test-linear",
          botId: iris.id,
          grantLevel: "write",
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await owner(SKILL_API_PATHS.save, {
          slug: "release-checklist",
          name: "Release checklist",
          description: "Check issues.",
          body: "List open issues.",
        })
      ).ok,
    ).toBe(true);
    const other = await peer.newPage();
    other.setDefaultTimeout(12_000);
    for (const device of [page, other]) {
      await environment.signIn(device);
      await device.goto(environment.botHref(iris.id), { waitUntil: "domcontentloaded" });
    }
    await page.bringToFront();
    const composer = page.getByLabel("Message Iris");
    await composer.fill("Make a Bot to report open issues from GitHub and Linear every day.");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled({
      timeout: 30_000,
    });
    await composer.press("Enter");
    await page.getByRole("button", { name: "Atlas" }).click({ timeout: 20_000 });
    const card = page.getByRole("region", { name: "Create Nova?" });
    await expect(card).toContainText(job, { timeout: 20_000 });
    expect(requests[2]).toContain("Atlas");
    await expect(card).toContainText("Linear Read only");
    await expect(card).toContainText("GitHub Read only · Sign in after creating");
    await expect(card).toContainText("Release checklist");
    await expect(card).toContainText(formatRoutineTrigger(trigger));
    await expect(other.getByRole("region", { name: "Create Nova?" })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("proposal.png") });
    if (failWrites) {
      await checkRollback(root, owner, iris.id, card);
      await card.getByRole("button", { name: "Try again" }).click();
    } else {
      await createByKeyboard(page, card);
    }
    for (const device of [page, other]) {
      const result = device.getByRole("link", { name: /Created Nova/ });
      await expect(result).toContainText("Needs you to sign in to GitHub");
      await expect(device.getByRole("region", { name: "Create Nova?" })).toHaveCount(0);
    }
    await other.screenshot({ path: test.info().outputPath("peer.png") });
    await page.getByRole("link", { name: /Created Nova/ }).click();
    await expect(page.getByText(summary)).toBeVisible();
    const { bots } = listBotsResponseSchema.parse(await (await owner("/api/bots", {})).json());
    expect(bots).toHaveLength(2);
    const nova = bots.find(({ name }) => name === "Nova")!;
    expect(nova.needsYouCount).toBe(1);
    if (failWrites) return;
    const routine = await verifyBot(owner, nova.id, due);
    const signIn = page.locator('[data-slot="connector-card"]');
    await expect(signIn).toContainText("Connect GitHub for Nova?");
    await signIn.getByRole("button", { name: "Connect" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Use a token instead" }).click();
    await dialog.getByLabel("Token").fill("test-github");
    await dialog.getByRole("button", { name: /^Connect/ }).click();
    await expect(page.locator('[data-slot="connector-card-line"]')).toContainText("Connected");
    const { grants } = listConnectorsResponseSchema.parse(
      await (await owner("/api/connectors/list", { botId: nova.id })).json(),
    );
    expect(grants).toHaveLength(2);
    expect(grants).toMatchObject([
      { botId: nova.id, level: "read" },
      { botId: nova.id, level: "read" },
    ]);
    await expect
      .poll(async () => (await fetchRoutineDetail(owner, routine)).hits, { timeout: 160_000 })
      .toMatchObject([
        { manual: false, scheduledFor: due.getTime(), state: { kind: "reported", report } },
      ]);
    await expect(page.getByText(report)).toHaveCount(1, { timeout: 25_000 });
    await page.screenshot({ path: test.info().outputPath("report.png") });
    expect(requests).toHaveLength(4);
  } finally {
    await cleanUp(
      () => peer.close(),
      () => environment?.dispose(),
      () => core.stop(),
      () => model.close(),
      () => github.close(),
      () => linear.close(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
}

test("a question leads to one scheduled Bot with the approved access on both devices", async ({
  browser,
  page,
}) => {
  test.setTimeout(270_000);
  await workflow(browser, page, false);
});

test("a failed write leaves the proposal open and a retry creates exactly one Bot", async ({
  browser,
  page,
}) => {
  test.setTimeout(120_000);
  await workflow(browser, page, true);
});
