import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test, type Page } from "@playwright/test";

import {
  createBotResponseSchema,
  listBotsResponseSchema,
} from "../../contexts/bots/src/contract.ts";
import { listRoutinesResponseSchema } from "../../contexts/routines/src/contract.ts";
import { formatRoutineTrigger } from "../../contexts/routines/src/headless/index.ts";
import { openBotSettings } from "./bot-home.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { installScriptedCodingAgent } from "./fake-coding-agent.ts";
import { fetchRoutineDetail } from "./rust-routines-fixture.ts";
import { activeWorkerPids } from "./worker-upgrade-fixture.ts";

function installProposer(root: string, start: object) {
  installScriptedCodingAgent(root);
  const args = {
    name: "Nova",
    summary: "Checks the release.",
    responsibility: "Read the release notes and report changes.",
    start,
  };
  writeFileSync(
    join(root, "scripted-agent-bin", "codex"),
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex 0.99.0"; exit 0; fi
if [ "$1" = "login" ]; then exit 0; fi
prompt=$(cat)
case "$prompt" in
  *"ToolResult bot_propose_bot"*) echo '{"type":"item.completed","item":{"type":"agent_message","text":"Ready for review."}}' ;;
  *"Make Nova"*) echo '${JSON.stringify({ type: "tool_call", id: "proposal", name: "bot_propose_bot", arguments: args })}' ;;
  *"Read the release notes"*) echo '{"type":"item.completed","item":{"type":"agent_message","text":"Three changes."}}' ;;
  *) exit 1 ;;
esac
echo '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":1}}'
`,
  );
}

async function approveAndCrash(
  page: Page,
  root: string,
  environment: BrowserBotEnvironment,
  starts: string,
  routine: boolean,
) {
  const owner = await environment.owner();
  expect((await owner("/api/models/cli/detect", {})).ok).toBe(true);
  const created = await owner("/api/bots/create", {
    name: "Iris",
    preset: "blank",
    avatar: { seed: 5, tone: 5 },
  });
  const bot = createBotResponseSchema.parse(await created.json()).bot;
  await environment.signIn(page);
  await page.goto(environment.botHref(bot.id), { waitUntil: "domcontentloaded" });
  const composer = page.getByLabel("Message Iris");
  await composer.fill("Make Nova");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled({
    timeout: 30_000,
  });
  await composer.press("Enter");
  const card = page.getByRole("region", { name: "Create Nova?" });
  await expect(card).toContainText(starts, { timeout: 20_000 });
  await page.screenshot({ path: test.info().outputPath("proposal.png") });
  const create = card.getByRole("button", { name: /^(Create|Try again)$/ });
  if (routine) {
    using database = new DatabaseSync(join(root, "state", "bots.sqlite"));
    database.exec(
      "CREATE TRIGGER reject_routine BEFORE INSERT ON routine_routines BEGIN SELECT RAISE(ABORT, 'test failure'); END",
    );
    await create.click();
    await expect(card).toContainText("The Bot was not created");
    await expect(card.getByRole("button", { name: "Try again" })).toBeEnabled();
    const { bots } = listBotsResponseSchema.parse(await (await owner("/api/bots", {})).json());
    expect(bots.map((entry) => entry.name)).toEqual(["Iris"]);
    await page.screenshot({ path: test.info().outputPath("failed-create.png") });
    database.exec("DROP TRIGGER reject_routine");
  }
  await create.click();
  const ready = join(root, "proposal_start_committed.ready");
  await expect.poll(() => existsSync(ready), { timeout: 15_000 }).toBe(true);
  const pid = Number(readFileSync(ready, "utf8"));
  const workers = () => activeWorkerPids(environment.linked.hostDaemon.output(), "Runtime");
  expect(workers().at(-1)).toBe(pid);
  process.kill(pid, "SIGKILL");
  await expect.poll(() => workers().at(-1), { timeout: 20_000 }).not.toBe(pid);
  await page.reload({ waitUntil: "domcontentloaded" });
  const result = page.getByRole("link", { name: /Created Nova/ });
  await expect(result).toContainText(starts, { timeout: 30_000, ignoreCase: true });
  await result.click();
  await expect(page.getByLabel("Message Nova")).toBeVisible();
  await expect(page.getByText("Checks the release.")).toBeVisible();
  return owner;
}

for (const kind of ["now", "routine"] as const) {
  test(`a ${kind} proposal starts once after the Runtime stops immediately after Create`, async ({
    browser,
    page,
  }) => {
    test.setTimeout(210_000);
    const root = mkdtempSync("/tmp/sigo-proposal-start-");
    const core = await startCore(join(root, "core"), "bot-proposal-start");
    let environment: BrowserBotEnvironment | undefined;
    try {
      // Allow setup and crash recovery to finish before the first whole UTC minute.
      const due = new Date(Math.ceil((Date.now() + 65_000) / 60_000) * 60_000);
      const trigger = {
        kind: "schedule",
        scheduleKind: "cron",
        cron: `${due.getUTCMinutes()} ${due.getUTCHours()} * * *`,
        timezone: "UTC",
      } as const;
      installProposer(root, kind === "now" ? { kind } : { kind, trigger });
      writeFileSync(join(root, "before_tool_exec.release"), "");
      writeFileSync(join(root, "after_tool_exec_before_commit.release"), "");
      writeFileSync(join(root, "routine_before_admission.release"), "");
      writeFileSync(join(root, "routine_before_report.release"), "");
      environment = await startBrowserBotEnvironment({
        browser,
        root,
        coreSocket: core.socketPath,
        env: { SIGO_RUNTIME_BARRIER_DIR: root, SIGO_RUNTIME_IDLE_MS: "1200" },
      });
      const starts = kind === "now" ? "Now" : formatRoutineTrigger(trigger);
      const owner = await approveAndCrash(page, root, environment, starts, kind === "routine");
      if (kind === "now") {
        await expect(page.getByText("I start now.")).toBeVisible();
        await expect(page.getByText("Three changes.")).toHaveCount(1, { timeout: 20_000 });
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.getByText("Three changes.")).toHaveCount(1);
        await page.screenshot({ path: test.info().outputPath("report.png") });
      } else {
        const utc = formatRoutineTrigger(trigger, 0);
        await expect(page.getByText(`My schedule is ${utc} UTC.`)).toBeVisible();
        const { routines } = listRoutinesResponseSchema.parse(
          await (await owner("/api/routines", {})).json(),
        );
        expect(routines).toHaveLength(1);
        const routine = routines[0]!;
        expect(routine.nextRunAt).toBe(due.getTime());
        expect(routine.trigger).toEqual(trigger);
        await expect(page.getByText("Three changes.")).toHaveCount(0);
        await expect
          .poll(async () => (await fetchRoutineDetail(owner, routine.id)).hits, {
            timeout: 120_000,
          })
          .toMatchObject([
            {
              manual: false,
              scheduledFor: due.getTime(),
              state: { kind: "reported", report: "Three changes." },
            },
          ]);
        await expect(page.getByText("Three changes.")).toHaveCount(1, { timeout: 15_000 });
        await page.screenshot({ path: test.info().outputPath("report.png") });
        const section = await openBotSettings(page, "routines");
        const row = section.locator('[data-slot="routine-row"]');
        await expect(row).toContainText(starts);
        await row.locator('[data-slot="routine-toggle-switch"]').click();
        await expect(row).toHaveAttribute("data-enabled", "false");
        await row.locator('[data-slot="routine-more-button"]').click();
        await page.locator('[data-slot="routine-edit-button"]').click();
        await section.locator('[data-slot="routine-name-input"]').fill("Release digest");
        await section.locator('[data-slot="routine-save-button"]').click();
        await expect(row).toContainText("Release digest");
        await row.locator('[data-slot="routine-more-button"]').click();
        await page.locator('[data-slot="routine-delete-button"]').click();
        await page.locator('[data-slot="routine-delete-confirm"]').click();
        await expect(row).toHaveCount(0);
      }
    } finally {
      await cleanUp(
        () => environment?.dispose(),
        () => core.stop(),
        () => rmSync(root, { recursive: true, force: true }),
      );
    }
  });
}
