import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";

import { getRoutineResponseSchema } from "../../contexts/routines/src/contract.ts";
import { openBotSettings } from "./bot-home.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { startCore } from "./core-fixture.ts";

// SIGO-377 Playwright E2E covering:
// - Conversational SettingsCard (`automation` variant): asking Bot to create a Webhook routine opens
//   an inline SettingsCard (`AutomationCardBody`), requires explicit confirmation, reveals the
//   one-time Webhook URL strictly once, and masks it thereafter
// - Accidental chat paste of a raw Webhook URL is scrubbed before echoing in BotConversation
// - Bot settings `Triggers and automations`: creating Schedule & Condition routines, toggling
//   enabled state, editing a routine, muting routine notifications, and deleting a routine

test.describe("Standing Routines: conversational SettingsCard and Triggers and automations (SIGO-377)", () => {
  test.setTimeout(120_000);
  // Match the wide DeskBotChat and DeskBotRoutine renders at 2x.
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

  test("confirms Bot-proposed Webhook SettingsCard, scrubs chat token pastes, and manages Schedule/Condition/Webhook routines in Triggers and automations", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-routines-e2e-");
    const core = await startCore(join(root, "core"), "routines-e2e");
    let localEnv: BrowserBotEnvironment | undefined;

    try {
      localEnv = await startBrowserBotEnvironment({
        browser,
        root,
        coreSocket: core.socketPath,
        scriptedCodingAgent: true,
      });
      await page.addInitScript({
        path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
      });
      await localEnv.signIn(page);
      await page.goto(localEnv.href, { waitUntil: "domcontentloaded" });

      // 1. Create a blank Bot via API and open its conversation.
      const owner = await localEnv.owner();
      const createRes = await owner("/api/bots/create", {
        name: "Orion",
        preset: "blank",
        avatar: { seed: 6, tone: 2 },
      });
      expect(createRes.status).toBe(200);
      const bot = ((await createRes.json()) as { bot: { id: string } }).bot;

      const sidebar = page.getByRole("complementary", { name: "Sidebar" });
      await sidebar.locator(`[data-slot="bot-row"][data-bot-id="${bot.id}"]`).click();

      // 2. Ask the Bot in chat to set up a Webhook routine -> opens conversational SettingsCard.
      const composer = page.getByRole("textbox", { name: "Message Orion" });
      await composer.fill("Set up a webhook routine for Sentry alerts");
      await composer.press("Enter");

      const automationCard = page.locator(
        '[data-slot="bot-decision-card"][data-kind="setting"][data-state="open"]',
      );
      await expect(automationCard).toBeVisible();
      await expect(automationCard.locator('[data-slot="automation-setting-body"]')).toBeVisible();

      // Routine does not exist until confirmed.
      const beforeConfirm = await owner("/api/routines", { botId: bot.id });
      const beforeData = (await beforeConfirm.json()) as { routines: unknown[] };
      expect(beforeData.routines).toHaveLength(0);

      await expect(automationCard).not.toContainText("Fast routine model");
      await expect(automationCard).not.toContainText("Main brain model");
      // 3. Confirm the SettingsCard -> creates routine and displays one-time Webhook URL banner.
      await automationCard.getByRole("button", { name: "Create routine" }).click();

      const oneTimeBanner = page.locator('[data-slot="chat-one-time-webhook-url"]');
      await expect(oneTimeBanner).toBeVisible();
      const fullWebhookUrl = (
        await oneTimeBanner.getByRole("group", { name: "Webhook address" }).textContent()
      )?.trim();
      expect(fullWebhookUrl).toMatch(/\/wh\/wh_/);
      const rawToken = fullWebhookUrl!.split("/wh/")[1]!;

      // Dismiss one-time banner -> URL is never shown again.
      await oneTimeBanner.getByRole("button", { name: "Done" }).click();
      await expect(oneTimeBanner).toBeHidden();

      // 4. Accidentally paste the raw Webhook URL in chat -> scrubbed before echoing!
      await composer.fill(`Debug hook ${fullWebhookUrl}`);
      await composer.press("Enter");
      await expect(
        page.locator('[data-slot="bot-user-message"]', { hasText: "[redacted webhook URL]" }),
      ).toBeVisible();
      await expect(
        page.locator('[data-slot="bot-user-message"]', { hasText: rawToken }),
      ).toHaveCount(0);

      // An older release left a Routine that watches a service.
      const database = new DatabaseSync(join(root, "state", "bots.sqlite"));
      database
        .prepare(
          `INSERT INTO routine_routines (
             id, environment_id, bot_id, name, instructions, trigger_kind, trigger_json,
             enabled, cooldown_ms, next_run_at, version, created_at, updated_at
           ) SELECT 'rtn_service1', environment_id, bot_id, 'Linear watch', 'Look at new issues.',
             'condition', ?, 1, 0, 1, 1, created_at + 1, updated_at
           FROM routine_routines WHERE bot_id = ? LIMIT 1`,
        )
        .run(
          JSON.stringify({
            kind: "condition",
            source: {
              sourceKind: "connector",
              connectionId: "conn_linear1",
              toolName: "linear_list_issues",
              args: {},
              metric: "count",
            },
            operator: "gte",
            threshold: 5,
            pollIntervalMs: 60_000,
          }),
          bot.id,
        );
      database.close();
      expect(
        (await owner("/api/routines/check-conditions", { routineId: "rtn_service1" })).status,
      ).toBe(200);

      // 5. Open Settings -> Routines.
      const section = await openBotSettings(page, "routines");
      await expect(section.locator('[data-slot="bot-triggers-and-automations"]')).toBeVisible();

      // Existing Webhook routine shows masked URL, never the raw token.
      const webhookRow = section.locator('[data-slot="routine-row"][data-trigger-kind="webhook"]');
      await expect(webhookRow).toBeVisible();
      await expect(webhookRow).toContainText("/wh/••••••••");
      await expect(webhookRow).not.toContainText(rawToken);

      // 6. Create a Schedule Routine in the form.
      await section.locator('[data-slot="routine-add-button"]').click();
      await section.getByRole("radio", { name: "Webhook" }).click();
      const signature = section.getByRole("group", { name: "Signature" });
      await expect(signature.getByLabel("Signature header, optional")).toBeVisible();
      await expect(
        signature.getByText(
          "Without a signature, Orion only proposes a Task and you start it, because anyone who has the address can call it.",
        ),
      ).toBeVisible();
      await signature.getByLabel("Signature header, optional").focus();
      await page.keyboard.press("Tab");
      await expect(signature.getByLabel("Signing secret, optional")).toBeFocused();
      await page.screenshot({ path: test.info().outputPath("webhook-signature.png") });
      await section.getByRole("radio", { name: "Schedule" }).click();
      await section.locator('[data-slot="routine-name-input"]').fill("Morning triage");
      const repeat = section.locator('[data-slot="routine-repeat-select"]');
      await repeat.selectOption("interval");
      await section.locator('[data-slot="routine-interval-input"]').fill("4");
      await section.locator('[data-slot="routine-instructions-input"]').fill("Check new issues.");
      await section.locator('[data-slot="routine-save-button"]').click();
      await expect(
        section.getByText("Five minutes is the shortest. Write 5 or more."),
      ).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("short-interval.png") });
      await repeat.selectOption("cron");
      await section.locator('[data-slot="routine-cron-input"]').fill("1,58 * * * *");
      await section.locator('[data-slot="routine-save-button"]').click();
      await expect(
        section.getByText("Leave at least five minutes between scheduled times.", { exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("short-cron.png") });
      await section.locator('[data-slot="routine-cron-input"]').fill("0 9 * * 1-5");
      await section
        .locator('[data-slot="routine-instructions-input"]')
        .fill("Summarize open issues and PR checks.");
      await section.locator('[data-slot="routine-save-button"]').click();

      const scheduleRow = section.locator(
        '[data-slot="routine-row"][data-trigger-kind="schedule"]',
      );
      await expect(scheduleRow).toBeVisible();
      await expect(scheduleRow).toContainText("Morning triage");

      // Toggle off and back on.
      await scheduleRow.locator('[data-slot="routine-toggle-switch"]').click();
      await expect(scheduleRow).toHaveAttribute("data-enabled", "false");
      await scheduleRow.locator('[data-slot="routine-toggle-switch"]').click();
      await expect(scheduleRow).toHaveAttribute("data-enabled", "true");

      const routineId = await scheduleRow.getAttribute("data-routine-id");
      // The row opens history. A manual start stays on that page (decision 0233).
      await scheduleRow.locator('[data-slot="routine-open-button"]').click();
      await expect(section.getByText("Summarize open issues and PR checks.")).toBeVisible();
      const history = section.getByRole("region", { name: "What happened" });
      await expect(history).toContainText("Nothing yet.");
      await section.getByRole("button", { name: "Start now" }).click();
      await expect(history.getByRole("button")).toContainText("Ready for the next step.", {
        timeout: 30000,
      });
      const problems = await section.evaluate(async (panel) => {
        const axe = Reflect.get(window, "axe") as typeof import("axe-core");
        const { violations } = await axe.run(panel, {
          runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
        });
        return violations.map(({ id, nodes }) => ({
          id,
          targets: nodes.map((node) => node.target),
        }));
      });
      expect(problems).toEqual([]);
      await page.screenshot({
        path: test.info().outputPath("routine-report.png"),
        clip: { x: 1092, y: 0, width: 348, height: 900 },
      });
      await history.getByRole("button").click();
      await expect(page.getByText("Started by you", { exact: false })).toBeVisible();
      const reply = page.getByPlaceholder("Reply to Orion about this");
      await expect(reply).toBeVisible();
      await expect(page.locator('[data-slot="bot-user-message"]')).toHaveCount(0);
      await expect(page.locator('[data-slot="bot-assistant-message"]')).toContainText(
        "Ready for the next step.",
      );
      await page.screenshot({ path: test.info().outputPath("routine-conversation.png") });
      await page.getByRole("button", { name: "Back to Orion" }).click();
      await expect(composer).toBeVisible();
      const report = page
        .locator('[data-slot="routine-report"]')
        .filter({ hasText: "Morning triage" });
      await expect(report).toContainText("Ready for the next step.");
      await page.screenshot({ path: test.info().outputPath("routine-main.png") });
      await report.click();
      await reply.fill("merge the second one");
      await reply.press("Enter");
      await expect(page.locator('[data-slot="bot-user-message"]')).toHaveText(
        "merge the second one",
      );
      await expect(page.locator('[data-slot="bot-assistant-message"]')).toHaveCount(2, {
        timeout: 30000,
      });
      await page.screenshot({ path: test.info().outputPath("routine-replied.png") });
      await page.getByRole("button", { name: "Back to Orion" }).click();
      await expect(page.getByText("merge the second one")).toHaveCount(0);
      await section.getByRole("button", { name: "Edit\u2026" }).click();
      await section.locator('[data-slot="routine-name-input"]').fill("Morning triage updated");
      await section.locator('[data-slot="routine-save-button"]').click();
      await expect(scheduleRow).toContainText("Morning triage updated");

      // 7. Create a Condition Routine in the form.
      await section.locator('[data-slot="routine-add-button"]').click();
      await section.locator('[data-slot="routine-name-input"]').fill("Branch drift watch");
      await section
        .locator('[data-slot="routine-trigger-kind-option"][data-trigger-kind="condition"]')
        .click();
      await section.locator('[data-slot="routine-threshold-input"]').fill("3");
      await section
        .locator('[data-slot="routine-instructions-input"]')
        .fill("Notify if local branch falls 3 commits behind main.");
      await section.locator('[data-slot="routine-save-button"]').click();

      const conditionRow = section.locator(
        '[data-slot="routine-row"][data-trigger-kind="condition"]',
      );
      await expect(conditionRow).toBeVisible();
      await expect(conditionRow).toContainText("Branch drift watch");

      // 8. Turn off the notifications about what this Bot starts by itself.
      const notifySwitch = section.locator('[data-slot="routine-bot-notify-switch"]');
      await expect(notifySwitch).toHaveAttribute("aria-checked", "true");
      await notifySwitch.click();
      await expect(notifySwitch).toHaveAttribute("aria-checked", "false");

      // 9. Delete the Condition routine from its More menu; deleting always confirms first.
      await conditionRow.locator('[data-slot="routine-more-button"]').click();
      await page.locator('[data-slot="routine-delete-button"]').click();
      await page.locator('[data-slot="routine-delete-confirm"]').click();
      await expect(conditionRow).toHaveCount(0);

      // 10. The Routine that watched a service is off, says why, and runs again once it has another
      //     trigger (ADR-0110).
      const serviceRow = section.locator('[data-routine-id="rtn_service1"]');
      await expect(serviceRow).toContainText(
        "A condition can only watch a repository, not a service. Edit this routine and choose Schedule or Webhook, then turn it on.",
      );
      const serviceSwitch = serviceRow.locator('[data-slot="routine-toggle-switch"]');
      await expect(serviceSwitch).toBeDisabled();
      await serviceRow.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath("turned-off-routine.png") });
      await serviceRow.locator('[data-slot="routine-open-button"]').click();
      await section.getByRole("button", { name: "Edit\u2026" }).click();
      await section.locator('[data-slot="routine-save-button"]').click();
      await expect(serviceRow).toContainText("Weekdays at 09:00");
      await serviceSwitch.click();
      await expect(serviceRow).toHaveAttribute("data-enabled", "true");

      const finalRes = await owner("/api/routines", { botId: bot.id });
      const finalData = (await finalRes.json()) as {
        routines: Array<{ name: string }>;
        notificationsMuted: boolean;
      };
      expect(finalData.notificationsMuted).toBe(true);
      expect(finalData.routines.map((r) => r.name)).toContain("Morning triage updated");
      expect(finalData.routines.map((r) => r.name)).not.toContain("Branch drift watch");
      const detail = getRoutineResponseSchema.parse(
        await (await owner("/api/routines/get", { routineId })).json(),
      );
      const link = new URL(page.url());
      link.searchParams.set("decision", `routine:${routineId}:${detail.hits[0]!.turnId}`);
      await page.goto(link.href, { waitUntil: "domcontentloaded" });
      await expect(reply).toBeVisible({ timeout: 20000 });
      await expect(page.locator('[data-slot="bot-user-message"]')).toHaveText(
        "merge the second one",
      );
    } finally {
      await localEnv?.dispose();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
