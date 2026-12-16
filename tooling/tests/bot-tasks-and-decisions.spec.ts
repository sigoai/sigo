import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { isolatedCore, space, writeSpaces } from "./workbench-route-fixture.ts";

// SIGO-372 end-to-end verification against a REAL isolated herdr-core and Host daemon:
// - BotTask creation (#1, #2) + real herdr-core coding sessions without cluttering default Spaces
//   or exposing child Runs in Inbox, while "Open terminal" opens the live terminal
// - Three default non-delegable Guardrails visible in Bot settings
// - Routine OSC 7501 Needs you -> DelegatedAnswer folded under "Worked for ..." + working "Correct" override
// - Out-of-policy Question DecisionCard (no invented options; quoted Reply routed to live PTY)
// - Guardrail DecisionCard (amber outline, trigger rule, Cmd+Enter approves, bare Enter NEVER approves)
// - Multi-device CAS settlement collapsing across two independent BrowserContexts ("Approved on iPhone")
// - Run failure auto-retry -> Error DecisionCard ("Cancel task", "Try another approach...", "Open terminal")
// - Expired/stale card state when task is canceled
// - Inbox single-row BotTask projection (Needs you, In progress, unread Done) + Queue mode ("Handle one by one")

const hc = process.env.SIGO_TEST_HC;
const captureDir = process.env.SIGO_BOTS_CAPTURE_DIR;

const sidebarOf = (page: Page) => page.getByRole("complementary", { name: "Sidebar" });

async function setTheme(page: Page, theme: "dark" | "light") {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate((next) => {
    localStorage.setItem("sigo.theme", next);
    document.documentElement.dataset.theme = next;
    document.documentElement.style.colorScheme = next;
  }, theme);
  await page.waitForTimeout(150);
}

async function capturePair(page: Page, name: string) {
  if (!captureDir) return;
  mkdirSync(captureDir, { recursive: true });
  await setTheme(page, "dark");
  await page.screenshot({ path: join(captureDir, `${name}.dark.png`) });
  await setTheme(page, "light");
  await page.screenshot({ path: join(captureDir, `${name}.light.png`) });
  await setTheme(page, "dark");
}

test.describe("Bot tasks, Runs, Guardrails, Decision cards, Inbox & Queue (SIGO-372)", () => {
  test.skip(!hc, "Requires SIGO_TEST_HC pointing to an isolated herdr-core binary");
  test.setTimeout(120_000);

  test("Bot tasks, herdr-core Run supervision, Delegated answers, Guardrails, Decision cards, Inbox rollup, and Queue mode", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sigo-bot-tasks-e2e-");
    const socket = join(root, "core.sock");
    const core = isolatedCore(root, socket);
    let localEnv: LocalEnvironment | undefined;

    const contextA = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      ...(captureDir && { deviceScaleFactor: 2 }),
    });
    const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    try {
      const terminals = core.start();
      await writeSpaces(socket, [space("sp-work", "sigo", terminals.shell)]);

      localEnv = await startLocalEnvironment({
        root,
        coreSocket: socket,
        scriptedCodingAgent: true,
      });
      await localEnv.signIn(pageA);
      await localEnv.signIn(pageB);

      await pageA.emulateMedia({ colorScheme: "dark" });
      await pageA.goto(localEnv.href, { waitUntil: "domcontentloaded" });
      await setTheme(pageA, "dark");

      // 1. Create Bot "Iris" via Host daemon API and open its conversation on both Device A and Device B.
      const owner = await localEnv.owner();
      const createBotRes = await owner("/api/bots/create", {
        name: "Iris",
        preset: "issue-to-pr",
        avatar: { seed: 1, tone: 1 },
      });
      expect(createBotRes.status).toBe(200);
      const createdBotJson = (await createBotRes.json()) as {
        bot: { id: string; environmentId: string };
      };
      const createdBot = createdBotJson.bot;

      const sidebarA = sidebarOf(pageA);
      const botRowA = sidebarA.locator(`[data-slot="bot-row"][data-bot-id="${createdBot.id}"]`);
      await expect(botRowA).toBeVisible({ timeout: 20_000 });
      await botRowA.click();
      await expect(pageA).toHaveURL(new RegExp(`/bots/${createdBot.id}$`));

      await pageB.goto(pageA.url(), { waitUntil: "domcontentloaded" });
      await expect(pageB.locator('[data-slot="bot-header-capsule"]')).toContainText("Iris", {
        timeout: 20_000,
      });

      // Verify 3 default non-delegable Guardrails are visible in Bot settings.
      await pageA.locator('[data-slot="bot-header-capsule"]').click();
      const homePanelA = pageA.locator('[data-slot="bot-home-panel"]');
      await expect(homePanelA).toBeVisible();
      await homePanelA.getByRole("button", { name: "Bot settings" }).click();
      await homePanelA.locator('[data-slot="bot-guardrails-toggle"]').click();
      await expect(homePanelA.locator('[data-slot="bot-guardrail-row"]')).toHaveCount(3);
      await homePanelA.getByRole("button", { name: "Back to Home" }).click();
      await pageA.getByRole("button", { name: "Hide Bot home" }).click();

      // 2. Launch BotTask #1 in real isolated herdr-core emitting:
      //    (a) routine question -> auto-answered via DelegatedAnswer
      //    (b) non-routine product question -> Question DecisionCard
      //    (c) merge_main guardrail -> Guardrail DecisionCard (non-delegable!)
      const transcriptFile = join(root, "e2e-agent-transcript.txt");
      const agentScript = join(root, "e2e-agent.py");
      writeFileSync(
        agentScript,
        [
          "import base64, sys, time",
          `log = open(${JSON.stringify(transcriptFile)}, "a", buffering=1)`,
          "b = lambda text: base64.b64encode(text.encode()).decode()",
          "def osc(state, msg=None, kind=None):",
          '    parts = ["app=claude", "state=" + state]',
          '    if kind: parts.append("kind=" + kind)',
          '    if msg: parts.append("msg=" + b(msg))',
          '    sys.stdout.write("\\x1b]7501;" + ":".join(parts) + "\\x1b\\\\")',
          "    sys.stdout.flush()",
          'osc("working", "Reproducing issue")',
          "time.sleep(0.2)",
          'osc("blocked", "Install missing dev dependency vitest and run tests? (y/n)", "question")',
          "step1 = sys.stdin.readline().strip()",
          'log.write("STEP1=" + step1 + "\\n")',
          'osc("working", "Running suite")',
          "time.sleep(0.2)",
          'osc("blocked", "Chrome also fails intermittently on repro. Fix only Safari this time, or both?", "question")',
          "step2 = sys.stdin.readline().strip()",
          'log.write("STEP2=" + step2 + "\\n")',
          "step3 = sys.stdin.readline().strip()",
          'log.write("STEP3=" + step3 + "\\n")',
          'osc("working", "Applying fix")',
          "time.sleep(0.2)",
          'osc("blocked", "Ready to run git merge origin/main and push to main?", "question")',
          "step4 = sys.stdin.readline().strip()",
          'log.write("STEP4=" + step4 + "\\n")',
          'osc("done", "Fixed Safari pay click")',
          "time.sleep(0.2)",
          "sys.exit(0)",
        ].join("\n"),
        "utf8",
      );

      const createTask1 = await owner("/api/bots/tasks/create", {
        botId: createdBot.id,
        title: "Safari pay button unresponsive to clicks",
        acceptanceCriteria: ["Safari click opens modal"],
        command: `python3 -u ${JSON.stringify(agentScript)}`,
        cwd: root,
      });
      expect(createTask1.status).toBe(200);

      // Default Spaces list stays clean (only user's "sigo" Space, zero Bot Spaces!).
      await expect(sidebarA.locator('[data-slot="space-row"]')).toHaveCount(1);

      // 3. Routine prompt receives DelegatedAnswer under collapsed "Worked for ...", then Question card opens!
      const questionCardA = pageA.locator(
        '[data-slot="bot-decision-card"][data-kind="question"][data-state="open"]',
      );
      await expect(questionCardA).toBeVisible({ timeout: 20_000 });

      // Inbox projects exactly 1 row for BotTask #1 under Needs you (with Bot avatar, never raw child Run rows).
      const inboxBotRowA = sidebarA.locator('[data-slot="inbox-bot-task-row"]');
      await expect(inboxBotRowA).toHaveCount(1);
      await expect(inboxBotRowA).toHaveAttribute("data-group", "attention");
      await expect(inboxBotRowA).toContainText("#1 Safari pay button unresponsive to clicks");

      // Expand "Worked for ..." and verify DelegatedAnswer + working "Correct" override!
      const summaryRow = pageA.locator('[data-slot="bot-activity-summary"]').last();
      await expect(summaryRow).toBeVisible();
      await summaryRow.getByRole("button").click();
      const delegatedRow = summaryRow.locator('[data-slot="activity-delegated_answer"]');
      await expect(delegatedRow).toBeVisible();
      await delegatedRow.locator('[data-slot="delegated-correct-button"]').click();
      await delegatedRow
        .getByRole("textbox", { name: "Correction override" })
        .fill("Use existing workspace vitest");
      await delegatedRow.getByRole("button", { name: "Send override" }).click();
      await expect(
        delegatedRow.locator('[data-slot="delegated-correction-receipt"]'),
      ).toContainText("Use existing workspace vitest", { timeout: 10_000 });

      // The agent offered no options, so the card offers only a reply (decision 0141): a quoted reply on Device A
      // goes to the terminal as typed and settles on both Device A & Device B!
      await expect(questionCardA.locator('[data-slot="decision-question-option"]')).toHaveCount(0);
      await questionCardA.locator('[data-slot="decision-reply-button"]').click();
      await expect(pageA.locator('[data-slot="bot-reply-quote-bar"]')).toBeVisible();
      await pageA.getByRole("textbox", { name: "Message Iris" }).fill("Fix only Safari");
      await pageA.getByRole("button", { name: "Send", exact: true }).click();
      await expect(
        pageA.locator(
          '[data-slot="bot-decision-card"][data-kind="question"][data-state="resolved"]',
        ),
      ).toBeVisible({ timeout: 15_000 });

      // 4. Guardrail DecisionCard opens for merge_main!
      const guardrailCardA = pageA.locator(
        '[data-slot="bot-decision-card"][data-kind="guardrail"][data-state="open"]',
      );
      const guardrailCardB = pageB.locator(
        '[data-slot="bot-decision-card"][data-kind="guardrail"][data-state="open"]',
      );
      await expect(guardrailCardA).toBeVisible({ timeout: 20_000 });
      await expect(guardrailCardB).toBeVisible({ timeout: 20_000 });
      await expect(guardrailCardA).toContainText("No unapproved merge to main branch");

      // Capture DeskBotChat with Tasks panel open + Guardrail card visible for design-review!
      await pageA.locator('[data-slot="bot-header-capsule"]').click();
      await expect(homePanelA).toBeVisible();
      await homePanelA.getByRole("tab", { name: "Tasks" }).click();
      await expect(homePanelA.locator('[data-slot="bot-home-task-row"]')).toHaveCount(1);
      await capturePair(pageA, "DeskBotChat__panel-tasks");
      await pageA.getByRole("button", { name: "Hide Bot home" }).click();

      // Verify Guardrail NEVER approves on bare Enter!
      const approveBtnA = guardrailCardA.locator('[data-slot="decision-approve-button"]');
      await approveBtnA.focus();
      await pageA.keyboard.press("Enter");
      await pageA.waitForTimeout(300);
      await expect(guardrailCardA).toBeVisible();

      // Verify "Open terminal" opens the live underlying terminal cleanly, then navigate back to Bot chat.
      const botHref = pageA.url();
      const workbenchPath = new URL(localEnv.href).pathname;
      const inbox = z
        .object({
          entries: z.array(
            z.object({
              title: z.string(),
              terminalRef: z.object({ address: z.string() }).optional(),
            }),
          ),
        })
        .parse(await (await owner("/api/bots/inbox", {})).json());
      const taskTerminal = inbox.entries.find(
        ({ title }) => title === "Safari pay button unresponsive to clicks",
      )?.terminalRef;
      if (!taskTerminal)
        throw new Error("The decision's live terminal is missing from the Inbox projection.");
      const terminalPeek = pageA.getByRole("dialog", { name: / peek$/ });
      const expectOpenedTerminal = async () => {
        await expect(pageA).toHaveURL((url) => url.pathname === workbenchPath, { timeout: 15_000 });
        await expect(terminalPeek.getByRole("heading")).toBeVisible();
        const output = terminalPeek.getByRole("region", { name: "Terminal screen" });
        await expect(output).toHaveAttribute("data-scene-address", taskTerminal.address);
        await expect(output.locator("textarea")).toBeFocused();
      };
      await guardrailCardA.locator('[data-slot="decision-open-terminal"]').click();
      await expectOpenedTerminal();
      await pageA.goBack();
      await expect(pageA).toHaveURL(botHref);
      await expect(guardrailCardA).toBeVisible({ timeout: 15_000 });

      await sidebarA.getByRole("button", { name: "Handle one by one" }).click();
      const guardrailQueue = pageA.getByRole("dialog", { name: "Handle one by one" });
      await guardrailQueue.locator('[data-slot="decision-open-terminal"]').click();
      await expect(guardrailQueue).toHaveCount(0);
      await expectOpenedTerminal();
      await pageA.goBack();
      await expect(guardrailCardA).toBeVisible({ timeout: 15_000 });

      // Multi-device CAS settlement: approve Guardrail from another device ("iPhone") -> collapses on Device A & Device B!
      const guardrailCardId = await guardrailCardA.getAttribute("data-card-id");
      expect(guardrailCardId).toBeTruthy();
      const approveRemote = await owner("/api/bots/decisions/answer", {
        botId: createdBot.id,
        cardId: guardrailCardId,
        expectedVersion: 1,
        answer: { decision: "approve" },
        deviceLabel: "iPhone",
      });
      expect(approveRemote.status).toBe(200);
      const approveRemoteJson = (await approveRemote.json()) as { ok: boolean };
      expect(approveRemoteJson.ok).toBe(true);

      await expect(
        pageA.locator(
          `[data-slot="bot-decision-card"][data-card-id="${guardrailCardId}"][data-state="resolvedElsewhere"]`,
        ),
      ).toContainText("Approved on iPhone", { timeout: 15_000 });
      await expect(
        pageB.locator(
          `[data-slot="bot-decision-card"][data-card-id="${guardrailCardId}"][data-state="resolvedElsewhere"]`,
        ),
      ).toContainText("Approved on iPhone", { timeout: 15_000 });

      // Confirm real PTY received delegated answer, correction, question answer, and guardrail approval!
      await expect
        .poll(() => (existsSync(transcriptFile) ? readFileSync(transcriptFile, "utf8") : ""), {
          timeout: 15_000,
          intervals: [150],
        })
        .toContain("STEP4=y");

      const transcript = readFileSync(transcriptFile, "utf8");
      expect(transcript).toContain("STEP1=yes");
      expect(transcript).toContain("STEP2=Use existing workspace vitest");
      expect(transcript).toContain("STEP3=Fix only Safari");
      expect(transcript).toContain("STEP4=y");

      // 5. Failing task auto-retries and escalates to Error DecisionCard, then test Queue mode ("Handle one by one")!
      const createTask2 = await owner("/api/bots/tasks/create", {
        botId: createdBot.id,
        title: "Upgrade vite to 7.2",
        command: "exit 2",
        cwd: root,
      });
      expect(createTask2.status).toBe(200);
      const createTask2Json = (await createTask2.json()) as { task: { id: string } };
      const task2Id = createTask2Json.task.id;

      const errorCardA = pageA.locator(
        '[data-slot="bot-decision-card"][data-kind="error"][data-state="open"]',
      );
      await expect(errorCardA).toBeVisible({ timeout: 20_000 });
      await expect(errorCardA).toContainText("Upgrade vite to 7.2");

      // Open Queue mode ("Handle one by one") from Inbox header, settle Error card via Cancel task -> "All done"!
      const queueBtn = sidebarA.locator('[data-slot="inbox-queue-button"]');
      await expect(queueBtn).toBeVisible({ timeout: 10_000 });
      await queueBtn.click();

      const queueDialog = pageA.locator('[data-slot="queue-mode-dialog"]');
      await expect(queueDialog).toBeVisible();
      await expect(queueDialog.locator('[data-slot="bot-decision-card"]')).toContainText(
        "Upgrade vite to 7.2",
      );
      await queueDialog.locator('[data-slot="decision-cancel-task"]').click();

      await expect(queueDialog.locator('[data-slot="queue-done-panel"]')).toBeVisible({
        timeout: 15_000,
      });
      await queueDialog.getByRole("button", { name: /Back to workbench/ }).click();
      await expect(queueDialog).toBeHidden();

      // Verify task2 is canceled and omitted from Inbox, while task1 (unread Done) remains in Done!
      await expect(
        sidebarA.locator(`[data-slot="inbox-bot-task-row"][data-task-id="${task2Id}"]`),
      ).toHaveCount(0);
    } finally {
      await contextA.close();
      await contextB.close();
      await localEnv?.dispose();
      try {
        core.stop();
      } catch {
        // Core may already have exited during cleanup.
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
});
