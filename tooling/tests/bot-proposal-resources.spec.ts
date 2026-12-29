import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";

import {
  createBotResponseSchema,
  listBotsResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import { modelAccessOverviewResponseSchema } from "../../contexts/model-access/src/contract.ts";
import {
  listSkillsResponseSchema,
  saveSkillResponseSchema,
} from "../../contexts/skills/src/contract.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { startFakeModelProvider } from "./fake-model-provider.ts";
import { SKILL_API_PATHS } from "./proto-backend/test-paths.ts";

test("a Bot proposal gives the new Bot only the chosen model and Skills, even when resources change", async ({
  browser,
  page,
}) => {
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-proposal-resources-");
  const apiKey = "sk-ant-e2e-proposal";
  const requests: string[] = [];
  const proposals = ["Unknown", "Nova", null, "Luna", null, "Echo", null, "Sol"];
  const model = await startFakeModelProvider({
    validApiKeys: [apiKey],
    onAnthropicReply(reply, body) {
      requests.push(JSON.stringify(body));
      const name = proposals.shift();
      if (name) {
        reply.call("bot_propose_bot", {
          name,
          summary: "Answers questions about the release.",
          responsibility: "Explain the release.",
          ...(name !== "Sol" && { modelId: "claude-code" }),
          skills:
            name === "Sol"
              ? []
              : [name === "Unknown" ? "absent" : "release-checklist", "pr-acceptance"],
        });
        return;
      }
      reply.send("The proposal is ready.");
      reply.finish();
    },
  });
  const core = await startCore(join(root, "core"), "proposal-resources");
  let environment: BrowserBotEnvironment | undefined;
  try {
    environment = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: core.socketPath,
      scriptedCodingAgent: true,
      env: {
        SIGO_TEST_MODE: "1",
        SIGO_MODEL_PROVIDER_BASE_URLS: JSON.stringify({ anthropic: model.baseUrl }),
      },
    });
    const owner = await environment.owner();
    const claude = join(root, "scripted-agent-bin", "claude");
    writeFileSync(claude, "#!/bin/sh\necho 'claude 1.0.0'\n", { mode: 0o755 });
    expect((await owner("/api/models/cli/detect", {})).ok).toBe(true);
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
    const saved = await owner(SKILL_API_PATHS.save, {
      slug: "release-checklist",
      name: "Release checklist",
      description: "Check the release.",
      body: "Review the release notes.",
    });
    const skill = saveSkillResponseSchema.parse(await saved.json()).skill;
    await environment.signIn(page);
    await page.goto(environment.botHref(iris.id), { waitUntil: "domcontentloaded" });
    const composer = page.getByLabel("Message Iris");
    const send = async (text: string) => {
      await composer.fill(text);
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled({
        timeout: 30_000,
      });
      await composer.press("Enter");
    };
    await send("Make a Bot for release questions.");
    const card = page.getByRole("region", { name: "Create Nova?" });
    await expect(card).toContainText("Release checklist", { timeout: 20_000 });
    await expect(card).toContainText("PR acceptance");
    await expect(page.getByText("The proposal is ready.")).toBeVisible();
    expect(requests[1]).toContain("Skill absent is unavailable");
    await expect(page.getByRole("region", { name: "Create Unknown?" })).toHaveCount(0);
    const capture = async (state: string) => {
      if (process.env.SIGO_BOTS_CAPTURE_DIR)
        await page.screenshot({ path: join(process.env.SIGO_BOTS_CAPTURE_DIR, state + ".png") });
    };
    const picker = card.getByRole("button", { name: "Model: Claude Code" });
    await picker.press("Enter");
    await expect(page.getByRole("menuitemradio")).toHaveCount(2);
    await capture("models");
    await page.keyboard.press("End");
    await expect(page.getByRole("menuitemradio", { name: /Codex/ })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(card.getByRole("button", { name: "Model: Codex" })).toBeFocused();
    const create = card.getByRole("button", { name: "Create", exact: true });
    // Fail a real binding after the model has been assigned, then retry this approval.
    using database = new DatabaseSync(join(root, "state", "bots.sqlite"));
    database.exec(
      "CREATE TRIGGER fail_skill BEFORE INSERT ON skill_bot_bindings WHEN NEW.enabled = 1 BEGIN SELECT RAISE(ABORT, 'binding failed'); END",
    );
    await create.click();
    await expect(card.getByRole("button", { name: "Try again" })).toBeEnabled();
    expect(
      listBotsResponseSchema
        .parse(await (await owner("/api/bots", {})).json())
        .bots.map((bot) => bot.name),
    ).toEqual(["Iris"]);
    database.exec("DROP TRIGGER fail_skill");
    await card.getByRole("button", { name: "Try again" }).click();
    await page.getByRole("link", { name: /Created Nova/ }).click();
    const nova = listBotsResponseSchema
      .parse(await (await owner("/api/bots", {})).json())
      .bots.find((bot) => bot.name === "Nova");
    expect(nova).toBeDefined();
    const overview = modelAccessOverviewResponseSchema.parse(
      await (await owner("/api/models/overview", { botId: nova?.id })).json(),
    );
    expect(overview.botModel?.brain).toMatchObject({ cliKind: "codex" });
    expect(
      (
        await owner(SKILL_API_PATHS.save, {
          slug: "other",
          name: "Other",
          description: "Other work.",
          body: "Do other work.",
        })
      ).ok,
    ).toBe(true);
    const skills = listSkillsResponseSchema.parse(
      await (await owner(SKILL_API_PATHS.list, { botId: nova?.id })).json(),
    );
    expect(
      skills.skills
        .filter((s) => s.enabledForBot)
        .map((s) => s.slug)
        .sort(),
    ).toEqual(["pr-acceptance", "release-checklist"]);
    const message = page.getByLabel("Message Nova");
    await message.fill("/release-checklist What should I check?");
    await message.press("Enter");
    await expect(page.getByText(/Nova applied \/release-checklist/)).toBeVisible({
      timeout: 20_000,
    });
    await page.goto(environment.botHref(iris.id), { waitUntil: "domcontentloaded" });
    await expect(composer).toBeVisible();
    await send("Make a second Bot for release questions.");
    const luna = page.getByRole("region", { name: "Create Luna?" });
    await expect(luna.getByRole("button", { name: "Model: Claude Code" })).toBeVisible({
      timeout: 20_000,
    });
    await luna.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByRole("link", { name: /Created Luna/ })).toBeVisible();
    const named = listBotsResponseSchema
      .parse(await (await owner("/api/bots", {})).json())
      .bots.find((bot) => bot.name === "Luna");
    const namedOverview = modelAccessOverviewResponseSchema.parse(
      await (await owner("/api/models/overview", { botId: named?.id })).json(),
    );
    expect(namedOverview.botModel?.brain).toMatchObject({ cliKind: "claude-code" });
    await send("Make one more.");
    const echo = page.getByRole("region", { name: "Create Echo?" });
    await expect(echo.getByRole("button", { name: "Model: Claude Code" })).toBeVisible({
      timeout: 20_000,
    });
    await echo.getByRole("button", { name: "Model: Claude Code" }).click();
    await page.getByRole("menuitemradio", { name: /Codex/ }).click();
    expect((await owner(SKILL_API_PATHS.delete, { skillId: skill.id })).ok).toBe(true);
    unlinkSync(join(root, "scripted-agent-bin", "codex"));
    await echo.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByRole("link", { name: /Created Echo/ }).click();
    await expect(page.getByText(/Codex is no longer ready/)).toBeVisible();
    await expect(page.getByText(/Release checklist is no longer available/)).toBeVisible();
    await expect(page.getByText("Echo needs a model")).toBeVisible();
    await page.goto(environment.botHref(iris.id), { waitUntil: "domcontentloaded" });
    unlinkSync(claude);
    expect((await owner("/api/models/cli/detect", {})).ok).toBe(true);
    await expect(composer).toBeVisible();
    await send("Make a Bot without a model.");
    const sol = page.getByRole("region", { name: "Create Sol?" });
    await expect(sol).toContainText("None is ready Sol starts when it has one", {
      timeout: 20_000,
    });
    await capture("no-model");
    await sol.getByRole("button", { name: "Create", exact: true }).click();
    await page.getByRole("link", { name: /Created Sol/ }).click();
    await expect(page.getByText("I need a model. Choose one in Bot settings.")).toBeVisible();
  } finally {
    await cleanUp(
      () => environment?.dispose(),
      () => core.stop(),
      () => model.close(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
