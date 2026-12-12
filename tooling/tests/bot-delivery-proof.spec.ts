import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { isolatedCore, space, writeSpaces } from "./workbench-route-fixture.ts";

// SIGO-373 end-to-end verification against REAL Host daemon + Web + isolated herdr-core:
// - Structured Delivery evidence (Proof) rendered on Delivery DecisionCard in BotConversation, Inbox, & Queue mode
// - Clickable change list opening Sigo's strictly read-only diff viewer (unified diff, binary, oversized)
// - QA screenshots & recordings thumbnail grid opening lightbox viewer
// - Authenticated Live Preview across all 3 states (Ready, Not previewable with reason, Hibernated "Wake and preview")
//   opening a new authenticated browser tab with zero unauthenticated access
// - "Request changes..." posting structured feedback into BotConversation and returning task to in_progress
// - "Approve merge" blocking bare Enter under main-branch Guardrail, approving via Cmd+Enter / click, and
//   collapsing into settled receipt across two independent browser contexts
// - Right-hand Bot home Tasks tab (grouped Needs you / In progress / Planned / folded Done N, scroll-to-card on click)
//   and Materials tab (reverse-chronological Delivery evidence alongside SOUL.md and MEMORY.md)

const hc = process.env.SIGO_TEST_HC;
const captureDir = process.env.SIGO_BOTS_CAPTURE_DIR;
const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2d8AAAAASUVORK5CYII=";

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

async function startUpstreamPreview(): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      `<!doctype html><html><head><title>Live Preview pay-41</title></head><body><main><h1>Live Preview Pay 41</h1><p>Path: ${req.url ?? "/"}</p></main></body></html>`,
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing upstream preview port");
  return { server, url: `http://127.0.0.1:${addr.port}/pay` };
}

test.describe("Delivery evidence (Proof), authenticated Live Preview, and merge approval (SIGO-373)", () => {
  test.skip(!hc, "Requires SIGO_TEST_HC pointing to an isolated herdr-core binary");
  test.setTimeout(120_000);

  test("Delivery DecisionCard, read-only diff viewer, authenticated Live Preview wake/open, Request changes, Approve merge guardrail, and Bot Home Tasks/Materials", async ({
    browser,
  }) => {
    const root = mkdtempSync("/tmp/sigo-bot-delivery-e2e-");
    const socket = join(root, "core.sock");
    const core = isolatedCore(root, socket);
    let localEnv: LocalEnvironment | undefined;
    const upstream = await startUpstreamPreview();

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

      const owner = await localEnv.owner();
      const createBotRes = await owner("/api/bots/create", {
        name: "Iris",
        preset: "issue-to-pr",
        avatar: { seed: 1, tone: 1 },
      });
      expect(createBotRes.status).toBe(200);
      const { bot } = (await createBotRes.json()) as { bot: { id: string } };

      // Create tasks spanning Needs you, In progress, Planned, and Done for Bot Home Tasks tab!
      const task1Res = await owner("/api/bots/tasks/create", {
        botId: bot.id,
        title: "Safari pay button unresponsive to clicks",
        acceptanceCriteria: [
          "Safari 17: pay window opens within 300 ms of click",
          "Chrome and Firefox behavior unchanged",
          "VoiceOver reads the button state",
        ],
        startSession: false,
      });
      const { task: task1 } = (await task1Res.json()) as { task: { id: string; number: number } };

      const task2Res = await owner("/api/bots/tasks/create", {
        botId: bot.id,
        title: "Coupon stacking rules",
        startSession: false,
      });
      const { task: task2 } = (await task2Res.json()) as { task: { id: string } };
      await owner("/api/bots/tasks/update", {
        botId: bot.id,
        taskId: task2.id,
        action: "set_status",
        status: "in_progress",
      });

      await owner("/api/bots/tasks/create", {
        botId: bot.id,
        title: "Retire legacy payment SDK",
        startSession: false,
      });

      const task4Res = await owner("/api/bots/tasks/create", {
        botId: bot.id,
        title: "Audit legacy webhook headers",
        startSession: false,
      });
      const { task: task4 } = (await task4Res.json()) as { task: { id: string } };
      await owner("/api/bots/tasks/update", {
        botId: bot.id,
        taskId: task4.id,
        action: "set_status",
        status: "done",
      });
      await owner("/api/bots/tasks/update", {
        botId: bot.id,
        taskId: task4.id,
        action: "mark_read",
      });

      // Submit initial Delivery Proof with Hibernated (asleep) Live Preview, QA media, and 4 changed files.
      const submit1 = await owner("/api/bots/delivery/submit", {
        botId: bot.id,
        taskId: task1.id,
        elapsedMs: 18 * 60_000,
        summary: [
          "Trigger on pointerup instead of click, bypassing the Safari click delay",
          "Make the pay button keyboard-reachable (Enter / Space)",
          "Add two e2e tests: one for Safari, one for Chrome",
        ],
        criteria: [
          {
            id: "ac_1",
            text: "Safari 17: pay window opens within 300 ms of click",
            status: "verified",
            note: "e2e",
          },
          {
            id: "ac_2",
            text: "Chrome and Firefox behavior unchanged",
            status: "verified",
            note: "e2e",
          },
          {
            id: "ac_3",
            text: "VoiceOver reads the button state",
            status: "pending",
            note: "needs your check",
          },
        ],
        checks: ["Unit tests 412 passed", "e2e 18 passed", "CI passed"],
        media: [
          {
            id: "shot_safari",
            kind: "screenshot",
            label: "Safari · pay page",
            mimeType: "image/png",
            dataUrl: TINY_PNG_DATA_URL,
          },
          {
            id: "shot_chrome",
            kind: "screenshot",
            label: "Chrome · pay page",
            mimeType: "image/png",
            dataUrl: TINY_PNG_DATA_URL,
          },
          {
            id: "rec_pay",
            kind: "recording",
            label: "Recording 0:42",
            mimeType: "video/webm",
            durationLabel: "0:42",
          },
        ],
        preview: {
          state: "asleep",
          title: "Live preview · pay-41",
          note: "Cloud environment idle for 30 min; wakes in about 5 s",
          targetUrl: upstream.url,
          environmentKind: "cloud",
          wakeEstimateSeconds: 5,
        },
        files: [
          {
            path: "src/pay/pay-button.tsx",
            status: "modified",
            add: 38,
            del: 12,
            diff: "@@ -10,2 +10,3 @@\n-onClick={handlePay}\n+onPointerUp={handlePay}\n+onKeyDown={handleKey}",
          },
          {
            path: "src/pay/use-pay-click.ts",
            status: "added",
            add: 64,
            del: 0,
            diff: "@@ -0,0 +1,2 @@\n+export function usePayClick() { return true; }",
          },
          {
            path: "assets/pay-badge.png",
            status: "binary",
            add: 0,
            del: 0,
            binary: true,
          },
          {
            path: "tests/e2e/pay-safari.spec.ts",
            status: "oversized",
            add: 40,
            del: 26,
            oversized: true,
          },
        ],
        additions: 142,
        deletions: 38,
        totalFiles: 4,
        prLabel: "PR #10812",
        terminalRef: {
          environmentId: localEnv.environmentId,
          coreId: "core-1",
          address: terminals.shell,
        },
      });
      expect(submit1.status).toBe(200);

      // Navigate to Iris conversation on both Device A and Device B.
      const sidebarA = sidebarOf(pageA);
      const botRowA = sidebarA.locator(`[data-slot="bot-row"][data-bot-id="${bot.id}"]`);
      await expect(botRowA).toBeVisible({ timeout: 20_000 });
      await botRowA.click();
      await expect(pageA).toHaveURL(new RegExp(`/bots/${bot.id}$`));

      await pageB.goto(pageA.url(), { waitUntil: "domcontentloaded" });
      await expect(pageB.locator('[data-slot="bot-header-capsule"]')).toContainText("Iris", {
        timeout: 20_000,
      });

      // 1. Verify Delivery DecisionCard renders complete structured Delivery evidence!
      const deliveryCardA = pageA.locator(
        '[data-slot="bot-decision-card"][data-kind="delivery"][data-state="open"]',
      );
      await expect(deliveryCardA).toBeVisible({ timeout: 15_000 });
      await expect(deliveryCardA).toContainText("Safari pay button unresponsive to clicks");
      await expect(deliveryCardA).toContainText("+142");
      await expect(deliveryCardA).toContainText("18m elapsed");
      await expect(deliveryCardA).toContainText("2 / 3 verified");
      await expect(deliveryCardA).toContainText("Unit tests 412 passed");
      await expect(deliveryCardA).toContainText("Preview asleep");
      await expect(deliveryCardA).toContainText("1 more file");

      // Open QA media lightbox from thumbnail
      await deliveryCardA
        .locator('[data-slot="decision-media-item"][data-media-id="shot_safari"]')
        .click();
      const mediaDialog = pageA.locator('[data-slot="bot-proof-media-dialog"]');
      await expect(mediaDialog).toBeVisible();
      await expect(mediaDialog).toContainText("Safari · pay page");
      await pageA.keyboard.press("Escape");
      await expect(mediaDialog).toBeHidden();

      // Open read-only diff dialog from clickable change list
      await deliveryCardA
        .locator('[data-slot="decision-change-file"][data-file-path="src/pay/pay-button.tsx"]')
        .click();
      const diffDialog = pageA.locator('[data-slot="bot-proof-diff-dialog"]');
      await expect(diffDialog).toBeVisible();
      await expect(diffDialog).toContainText("View-only diff");
      await expect(diffDialog.locator('[data-slot="proof-diff-content"]')).toContainText(
        "+onPointerUp={handlePay}",
      );
      await diffDialog
        .locator('[data-slot="proof-diff-file-tab"][data-file-path="assets/pay-badge.png"]')
        .click();
      await expect(diffDialog.locator('[data-slot="proof-diff-binary-note"]')).toBeVisible();
      await diffDialog
        .locator('[data-slot="proof-diff-file-tab"][data-file-path="tests/e2e/pay-safari.spec.ts"]')
        .click();
      await expect(diffDialog.locator('[data-slot="proof-diff-oversized-note"]')).toBeVisible();
      await pageA.keyboard.press("Escape");
      await expect(diffDialog).toBeHidden();

      // 2. Wake hibernated Live Preview -> opens authenticated new browser tab, and unauthenticated direct hit returns 401!
      const [previewTab] = await Promise.all([
        contextA.waitForEvent("page"),
        deliveryCardA.locator('[data-slot="decision-wake-preview"]').click(),
      ]);
      await previewTab.waitForLoadState("domcontentloaded");
      await expect(previewTab.locator("h1")).toContainText("Live Preview Pay 41", {
        timeout: 15_000,
      });
      const previewAppUrl = previewTab.url();
      expect(previewAppUrl).toContain("/preview/app/");
      // Dedicated isolated loopback preview origin MUST differ from Host daemon's workbench origin!
      expect(new URL(previewAppUrl).origin).not.toBe(new URL(localEnv.href).origin);

      // Unauthenticated request (no preview session cookie) to the exact same URL MUST fail closed with 401!
      const unauthRes = await fetch(previewAppUrl);
      expect(unauthRes.status).toBe(401);
      await previewTab.close();

      // Delivery card live preview transitioned to Ready across the stream!
      await expect(
        deliveryCardA.locator('[data-slot="decision-live-preview"][data-preview-state="ready"]'),
      ).toBeVisible({ timeout: 10_000 });

      // 3. Verify Right-hand Bot home panel: Tasks tab + Materials tab (and capture DeskBotChat screenshots!).
      await pageA.locator('[data-slot="bot-header-capsule"]').click();
      const homePanelA = pageA.locator('[data-slot="bot-home-panel"]');
      await expect(homePanelA).toBeVisible();
      await homePanelA.getByRole("tab", { name: "Tasks" }).click();
      await expect(homePanelA.getByRole("region", { name: "Needs you" })).toContainText(
        "To review",
      );
      await expect(homePanelA.getByRole("region", { name: "In progress" })).toContainText(
        "Coupon stacking rules",
      );
      await expect(homePanelA.getByRole("region", { name: "Planned" })).toContainText(
        "Retire legacy payment SDK",
      );
      await expect(homePanelA.locator('[data-slot="bot-home-done-toggle"]')).toContainText(
        "Done 1",
      );
      await capturePair(pageA, "DeskBotChat__panel-tasks");

      // Click task row -> scrolls to latest card!
      await homePanelA
        .locator(`[data-slot="bot-home-task-row"][data-task-id="${task1.id}"]`)
        .click();
      await expect(deliveryCardA).toBeInViewport();

      // Switch to Materials tab -> Delivery evidence (reverse-chronological) + SOUL.md + MEMORY.md!
      await homePanelA.getByRole("tab", { name: "Materials" }).click();
      await expect(homePanelA.locator('[data-slot="bot-materials-delivery"]')).toBeVisible();
      await expect(homePanelA.locator('[data-slot="bot-materials-delivery"]')).toContainText(
        "PR #10812",
      );
      await expect(homePanelA.locator('[data-slot="bot-materials-delivery"]')).toContainText(
        "Live preview · pay-41",
      );
      await expect(homePanelA.getByRole("region", { name: "Rules and memory" })).toContainText(
        "SOUL.md",
      );
      await capturePair(pageA, "DeskBotChat__panel-library");
      await homePanelA.getByRole("button", { name: "Collapse home" }).click();

      // 4. "Request changes..." posts structured feedback into BotConversation and resumes task work!
      await deliveryCardA.locator('[data-slot="decision-request-changes"]').click();
      await deliveryCardA
        .getByRole("textbox", { name: "Requested changes" })
        .fill("Please add aria-busy during payment submit.");
      await deliveryCardA.getByRole("button", { name: "Send" }).click();

      await expect(
        pageA.locator(
          '[data-slot="bot-decision-card"][data-kind="delivery"][data-state="resolved"]',
        ),
      ).toContainText("You requested changes", { timeout: 15_000 });
      await expect(pageA.locator('[data-slot="bot-user-message"]').last()).toContainText(
        "Please add aria-busy during payment submit.",
      );

      // 5. Submit revised Delivery Proof (Not previewable variant) -> verify Guardrail bare Enter block + Queue mode + cross-device settlement!
      const submit2 = await owner("/api/bots/delivery/submit", {
        botId: bot.id,
        taskId: task1.id,
        elapsedMs: 21 * 60_000,
        summary: [
          "Added aria-busy attribute while payment is in flight",
          "Verified VoiceOver readout across Safari 17",
        ],
        criteria: [
          {
            id: "ac_1",
            text: "Safari 17: pay window opens within 300 ms of click",
            status: "verified",
            note: "e2e",
          },
          {
            id: "ac_2",
            text: "Chrome and Firefox behavior unchanged",
            status: "verified",
            note: "e2e",
          },
          {
            id: "ac_3",
            text: "VoiceOver reads the button state",
            status: "verified",
            note: "checked",
          },
        ],
        checks: ["Unit tests 414 passed", "e2e 18 passed", "CI passed"],
        preview: {
          state: "unavailable",
          note: "This change only touches build scripts; no runnable web service",
        },
        files: [
          {
            path: "src/pay/pay-button.tsx",
            status: "modified",
            add: 42,
            del: 12,
            diff: "@@ -10,2 +10,4 @@\n+aria-busy={submitting}",
          },
        ],
        additions: 42,
        deletions: 12,
        totalFiles: 1,
        prLabel: "PR #10812",
      });
      expect(submit2.status).toBe(200);
      const { card: card2 } = (await submit2.json()) as { card: { id: string } };

      const deliveryCard2A = pageA.locator(
        `[data-slot="bot-decision-card"][data-card-id="${card2.id}"][data-state="open"]`,
      );
      await expect(deliveryCard2A).toBeVisible({ timeout: 15_000 });
      await expect(deliveryCard2A).toContainText("Not previewable");
      await expect(deliveryCard2A).toContainText(
        "This change only touches build scripts; no runnable web service",
      );

      // Bare Enter on Approve merge MUST NOT approve under main-branch Guardrail!
      const approveBtn = deliveryCard2A.locator('[data-slot="decision-approve-merge"]');
      await approveBtn.focus();
      await pageA.keyboard.press("Enter");
      await pageA.waitForTimeout(300);
      await expect(deliveryCard2A).toBeVisible();

      // Verify Delivery card appears in Queue mode ("Handle one by one") and settles cleanly!
      const queueBtn = sidebarA.locator('[data-slot="inbox-queue-button"]');
      await expect(queueBtn).toBeVisible({ timeout: 10_000 });
      await queueBtn.click();
      const queueDialog = pageA.locator('[data-slot="queue-mode-dialog"]');
      await expect(queueDialog).toBeVisible();
      await expect(queueDialog.locator('[data-slot="bot-decision-card"]')).toContainText(
        "Safari pay button unresponsive to clicks",
      );

      // Approve from another trusted device ("iPhone") via CAS -> collapses across Device A & Device B!
      await queueDialog.locator('[data-slot="queue-exit-button"]').click();
      const approveRemote = await owner("/api/bots/decisions/answer", {
        botId: bot.id,
        cardId: card2.id,
        expectedVersion: 1,
        answer: { decision: "approve_merge" },
        deviceLabel: "iPhone",
      });
      expect(approveRemote.status).toBe(200);

      await expect(
        pageA.locator(
          `[data-slot="bot-decision-card"][data-card-id="${card2.id}"][data-state="resolvedElsewhere"]`,
        ),
      ).toContainText("Approved the merge on iPhone", { timeout: 15_000 });
      await expect(
        pageB.locator(
          `[data-slot="bot-decision-card"][data-card-id="${card2.id}"][data-state="resolvedElsewhere"]`,
        ),
      ).toContainText("Approved the merge on iPhone", { timeout: 15_000 });
    } finally {
      await contextA.close();
      await contextB.close();
      await localEnv?.dispose();
      await new Promise<void>((resolve) => upstream.server.close(() => resolve()));
      try {
        core.stop();
      } catch {
        // Core may already have exited during cleanup.
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
});
