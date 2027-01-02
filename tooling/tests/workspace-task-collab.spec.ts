import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { initialWorkspaceSyncRequest } from "../../apps/server/test/workspace-sync-request.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { listCollabRevisions } from "../../packages/collab/src/client-revisions.ts";
import { formatTaskDescriptionRoomId } from "../../packages/collab/src/schema.ts";
import { signInAs, startLocalService } from "./account-fixture.ts";
import { startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { pageUrl } from "./page-url.ts";
import { taskViewTab } from "./task-toolbar.ts";

// Workspace Tasks v1 — Collaborative rich-text description editor E2E (SIGO-655, ADR-0060, Decision 0075, 0124).
// Uses TWO+ real browser contexts against a real Miniflare sigo-server (`WorkspaceStore`, `CollabRoom`, D1, R2).

const MOD = process.platform === "darwin" ? "Meta" : "Control";
const SHOT_DPR = process.env.SIGO_DESIGN_SHOTS ? 2 : 1;

// Minimal valid 1x1 PNG bytes for pasted image upload verification.
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: SHOT_DPR,
});

async function openWorkspaceUrl(
  page: Page,
  localEnv: LocalEnvironment,
  service: Awaited<ReturnType<typeof startLocalService>>["service"],
  sessionToken: string,
  address: string,
  taskKey?: string,
) {
  await localEnv.signIn(page);
  await signInAs(page, service, sessionToken);
  const url = pageUrl(
    localEnv.href,
    service,
    taskKey ? { kind: "task", address, taskId: taskKey } : { kind: "tasks", address },
  );
  await page.goto(url, { waitUntil: "domcontentloaded" });
}

async function createTaskViaRpc(
  service: Awaited<ReturnType<typeof startLocalService>>["service"],
  sessionToken: string,
  workspaceId: string,
  payload: Record<string, unknown>,
) {
  const res = await service.fetch(
    `/v1/workspaces/${workspaceId}/sync/rpc/mutate`,
    initialWorkspaceSyncRequest(
      { Authorization: `Bearer ${sessionToken}` },
      {
        mutationId: `seed-${crypto.randomUUID()}`,
        type: "tasks.create",
        payload: {
          id: crypto.randomUUID(),
          ...payload,
        },
      },
    ),
  );
  expect(res.status).toBe(200);
  const parsed = (await res.json()) as {
    json?: { result?: { task?: { id: string; identifier: string; number: number } } };
  };
  const task = parsed.json?.result?.task;
  expect(task).toBeDefined();
  return task!;
}

async function readTaskMarkdownFromWorkspaceStore(
  service: Awaited<ReturnType<typeof startLocalService>>["service"],
  sessionToken: string,
  workspaceId: string,
  taskId: string,
): Promise<string> {
  const res = await service.fetch(
    `/v1/workspaces/${workspaceId}/sync/rpc/pull`,
    initialWorkspaceSyncRequest({ Authorization: `Bearer ${sessionToken}` }, { sinceSeq: 0 }),
  );
  expect(res.status).toBe(200);
  const parsed = (await res.json()) as {
    json?: {
      collections?: {
        collection?: string;
        items?: { id?: string; descriptionMarkdown?: string }[];
      }[];
    };
  };
  for (const col of parsed.json?.collections ?? []) {
    if (col.collection !== "tasks") continue;
    const match = col.items?.find((item) => item.id === taskId);
    if (match) return match.descriptionMarkdown ?? "";
  }
  return "";
}

test.describe("Workspace Tasks: collaborative description editor (SIGO-655)", () => {
  test.setTimeout(180_000);

  test("supports / slash menu + checklist markdown, live co-editing carets, local-only Cmd+Z vs outside Cmd+Z, offline auto-merge, pasted image + 404 gate, Earlier versions + restore, and 512 KB cap", async ({
    browser,
    page,
  }) => {
    const root = mkdtempSync("/tmp/sigo-workspace-task-collab-main-");
    const core = await startCore(join(root, "core"), "workspace-task-collab-main");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    let meiContext: BrowserContext | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const d1 = await service.d1();

      const leen = await createTestAccount(d1, { name: "Leen", email: "leen@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei@example.com" });
      const outsider = await createTestAccount(d1, { name: "Outsider", email: "out@example.com" });

      const createdWs = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${leen.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Payments",
          key: "PAY",
          address: "payments",
          color: "tile-1",
        }),
      });
      expect(createdWs.status).toBe(201);
      const workspace = (await createdWs.json()) as { id: string; address: string };
      await addWorkspaceMember(d1, workspace.id, mei, { invitedBy: leen });

      // Seed PAY-1 with empty client description.
      const pay1 = await createTaskViaRpc(service, leen.sessionToken, workspace.id, {
        title: "Fix Safari pay click",
        statusId: "status_in_review",
        priority: "high",
        assignee: { kind: "member", accountId: mei.accountId },
        dueDate: "2026-12-12",
      });
      expect(pay1.identifier).toBe("PAY-1");

      // Open PAY-1 in Context A (Leen) and Context B (Mei).
      await openWorkspaceUrl(
        page,
        localEnv,
        service,
        leen.sessionToken,
        workspace.address,
        "PAY-1",
      );
      const leenEditor = page.getByRole("textbox", { name: "Description" });
      await expect(leenEditor).toBeVisible({ timeout: 20_000 });

      meiContext = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        deviceScaleFactor: SHOT_DPR,
      });
      const meiPage = await meiContext.newPage();
      await openWorkspaceUrl(
        meiPage,
        localEnv,
        service,
        mei.sessionToken,
        workspace.address,
        "PAY-1",
      );
      const meiEditor = meiPage.getByRole("textbox", { name: "Description" });
      await expect(meiEditor).toBeVisible({ timeout: 20_000 });

      // 1. `/` slash menu + checklist click preserving `- [ ]` / `- [x]` in markdown.
      await leenEditor.click();
      await page.keyboard.type("The pay button fails on Safari 17.");
      await page.keyboard.press("Enter");
      await page.keyboard.type("/");
      const slashMenu = page.getByRole("menu", { name: "Insert block" });
      await expect(slashMenu).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /^Paragraph\b/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Heading 1/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Heading 2/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Heading 3/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Bulleted list/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Numbered list/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /To-do list/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Toggle/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Quote/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Callout/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Code/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Divider/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Image/ })).toBeVisible();
      await expect(slashMenu.getByRole("menuitem", { name: /Table/ })).toBeVisible();

      await recordDesignShot(page, {
        board: "DeskTaskDetail",
        state: { platform: "web", state: "slash", width: "wide" },
        theme: "light",
      });

      await slashMenu.getByRole("menuitem", { name: /To-do/ }).click();
      await expect(slashMenu).toBeHidden();
      await page.keyboard.type("Safari 17 opens checkout");
      await page.keyboard.press("Enter");
      await page.keyboard.type("VoiceOver reads button price");

      // Toggle first checkbox -> checked; second stays unchecked.
      const checkboxes = page.getByRole("region", { name: "Description" }).getByRole("checkbox");
      await expect(checkboxes).toHaveCount(2);
      await checkboxes.nth(0).click();
      await expect(checkboxes.nth(0)).toBeChecked();
      await expect(checkboxes.nth(1)).not.toBeChecked();

      // Verify Mei sees both the text and checked state in real time!
      await expect(meiEditor).toContainText("The pay button fails on Safari 17.");
      await expect(meiEditor).toContainText("Safari 17 opens checkout");
      await expect(meiEditor).toContainText("VoiceOver reads button price");
      const meiCheckboxes = meiPage
        .getByRole("region", { name: "Description" })
        .getByRole("checkbox");
      await expect(meiCheckboxes.nth(0)).toBeChecked({ timeout: 10_000 });
      await expect(meiCheckboxes.nth(1)).not.toBeChecked();

      // 2. Concurrent typing in two contexts + visible remote caret & member name (`co-editing`).
      await meiEditor.locator("p", { hasText: "VoiceOver reads button price" }).click();
      await meiPage.keyboard.press("End");
      await meiPage.keyboard.press("Enter");
      await meiPage.keyboard.press("Enter");
      await meiPage.keyboard.type("Mei live observation");

      await expect(leenEditor).toContainText("Mei live observation", { timeout: 10_000 });
      const meiCaret = page.getByRole("img", { name: "Mei is editing here" });
      await expect(meiCaret).toBeVisible({ timeout: 10_000 });
      await expect(page.locator(".sigo-collab-caret-label", { hasText: "Mei" })).toBeVisible();

      await recordDesignShot(page, {
        board: "DeskTaskDetail",
        state: { platform: "web", state: "co-editing", width: "wide" },
        theme: "light",
      });

      // 3. Editor Cmd+Z undoes ONLY local user's edits (not Mei's); outside editor Cmd+Z undoes Task property change.
      await leenEditor.click();
      await page.keyboard.press("End");
      await page.keyboard.type(" LeenTempUndoToken");
      await expect(leenEditor).toContainText("LeenTempUndoToken");
      await expect(meiEditor).toContainText("LeenTempUndoToken", { timeout: 10_000 });

      // Undo inside editor -> removes Leen's edit, preserves Mei's edit!
      await page.keyboard.press(`${MOD}+z`);
      await expect(leenEditor).not.toContainText("LeenTempUndoToken", { timeout: 5_000 });
      await expect(leenEditor).toContainText("Mei live observation");
      await expect(meiEditor).toContainText("Mei live observation");

      // Blur editor, change Priority via `P`, then press Cmd+Z outside editor -> reverts Priority!
      await page.getByRole("button", { name: "Payments", exact: true }).focus();
      await page.keyboard.press("p");
      const priorityMenu = page.getByRole("menu", { name: "Priority" });
      await expect(priorityMenu).toBeVisible();
      await priorityMenu.getByRole("menuitem", { name: "Urgent" }).click();
      await expect(page.getByRole("button", { name: "Priority: Urgent" })).toBeVisible();

      await page.keyboard.press(`${MOD}+z`);
      await expect(page.getByRole("button", { name: "Priority: High" })).toBeVisible({
        timeout: 10_000,
      });

      // 4. Offline auto-merge with zero conflict dialog.
      await meiContext.setOffline(true);
      await meiEditor.press(MOD === "Meta" ? "Meta+ArrowDown" : "Control+End");
      await meiPage.keyboard.press("Enter");
      await meiPage.keyboard.type("OfflineMeiBranch");
      await expect(meiEditor).toContainText("OfflineMeiBranch");

      await leenEditor.press(MOD === "Meta" ? "Meta+ArrowDown" : "Control+End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("OnlineLeenBranch");
      await expect(leenEditor).toContainText("OnlineLeenBranch");

      await meiContext.setOffline(false);
      await expect(leenEditor).toContainText("OfflineMeiBranch", { timeout: 15_000 });
      await expect(meiEditor).toContainText("OnlineLeenBranch", { timeout: 15_000 });
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(meiPage.getByRole("dialog")).toHaveCount(0);

      // 5. Pasted image upload -> uploading placeholder (`uploading`), visible in BOTH contexts, and non-member HTTP 404!
      let releaseUpload!: () => void;
      const uploadHold = new Promise<void>((resolve) => {
        releaseUpload = resolve;
      });
      let heldOnce = false;
      await page.route("**/v1/workspaces/*/attachments", async (route) => {
        if (!heldOnce && route.request().method() === "POST") {
          heldOnce = true;
          await uploadHold;
        }
        await route.continue();
      });

      await leenEditor.evaluate((el, b64) => {
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
        const file = new File([bytes], "safari-17-trace.png", { type: "image/png" });
        const dt = new DataTransfer();
        dt.items.add(file);
        const pasteEvent = new ClipboardEvent("paste", {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
        });
        el.dispatchEvent(pasteEvent);
      }, SAMPLE_PNG_BASE64);

      const uploadingFigure = page.locator('[data-slot="task-attachment-uploading"]');
      await expect(uploadingFigure).toBeVisible({ timeout: 10_000 });
      await expect(uploadingFigure).toContainText("safari-17-trace.png");

      await recordDesignShot(page, {
        board: "DeskTaskDetail",
        state: { platform: "web", state: "uploading", width: "wide" },
        theme: "light",
      });

      releaseUpload();
      await expect(uploadingFigure).toBeHidden({ timeout: 10_000 });

      const leenImg = page.locator('img[data-slot="task-attachment-image"]').first();
      await expect(leenImg).toBeVisible({ timeout: 15_000 });
      const meiImg = meiPage.locator('img[data-slot="task-attachment-image"]').first();
      await expect(meiImg).toBeVisible({ timeout: 15_000 });

      const attachmentPath = await leenImg.getAttribute("data-attachment-path");
      expect(attachmentPath).toMatch(/^\/v1\/workspaces\/[^/]+\/attachments\/[^/]+$/);

      // Non-member receives HTTP 404 (same as nonexistent Workspace), unauthenticated receives 401.
      const outsiderRes = await service.fetch(attachmentPath!, {
        headers: { Authorization: `Bearer ${outsider.sessionToken}` },
      });
      expect(outsiderRes.status).toBe(404);
      const unauthRes = await service.fetch(attachmentPath!);
      expect(unauthRes.status).toBe(401);

      // Close both editors so CollabRoom compacts, writes back markdown snapshot, and closes Revision 1!
      await meiPage.getByRole("button", { name: "Payments", exact: true }).click();
      await page.getByRole("button", { name: "Payments", exact: true }).click();

      // Verify markdown back-write preserved `- [x]` and `- [ ]` checklists!
      await expect
        .poll(
          () =>
            readTaskMarkdownFromWorkspaceStore(service, leen.sessionToken, workspace.id, pay1.id),
          { timeout: 15_000 },
        )
        .toContain("- [x] Safari 17 opens checkout");
      const persistedMarkdown = await readTaskMarkdownFromWorkspaceStore(
        service,
        leen.sessionToken,
        workspace.id,
        pay1.id,
      );
      expect(persistedMarkdown).toContain("- [ ] VoiceOver reads button price");

      // The Markdown projection can settle before the room closes its revision.
      const revisionCount = async () => {
        const history = await listCollabRevisions({
          workspaceId: workspace.id,
          roomId: formatTaskDescriptionRoomId(pay1.id),
          serviceOrigin: service.origin.origin,
          getToken: () => leen.sessionToken,
        });
        return history.revisions.length;
      };
      await expect.poll(revisionCount, { timeout: 15_000 }).toBe(1);

      // Reopen PAY-1, make a second edit, and leave again to close Revision 2!
      await taskViewTab(page, "All tasks").click();
      await page.getByText("Fix Safari pay click").first().click();
      await expect(leenEditor).toBeVisible({ timeout: 15_000 });
      await leenEditor.press(MOD === "Meta" ? "Meta+ArrowDown" : "Control+End");
      await page.keyboard.press("Enter");
      await page.keyboard.type("Second revision marker");
      await expect(leenEditor).toContainText("Second revision marker");
      await page.getByRole("button", { name: "Payments", exact: true }).click();
      await expect
        .poll(
          () =>
            readTaskMarkdownFromWorkspaceStore(service, leen.sessionToken, workspace.id, pay1.id),
          { timeout: 15_000 },
        )
        .toContain("Second revision marker");
      await expect.poll(revisionCount, { timeout: 15_000 }).toBe(2);

      // Earlier versions keeps the live description available alongside every saved version.
      await page.getByText("Fix Safari pay click").first().click();
      await expect(leenEditor).toBeVisible({ timeout: 15_000 });
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Earlier versions" }).click();

      const historyPanel = page.getByRole("complementary", { name: "Earlier versions" });
      await expect(historyPanel).toBeVisible({ timeout: 10_000 });
      const revisionOptions = historyPanel.getByRole("listitem");
      await expect(revisionOptions).toHaveCount(3, { timeout: 10_000 });
      await expect(historyPanel.getByRole("button", { name: /^Now/, pressed: true })).toBeVisible();

      await expect(revisionOptions.last()).toContainText("Leen and Mei");
      await revisionOptions.nth(1).getByRole("button").first().click();
      await page.getByRole("button", { name: "Restore this version" }).click();
      await expect(page.getByText("Nothing to restore.", { exact: false })).toBeVisible();
      await expect(revisionOptions).toHaveCount(3);
      // Mei keeps reading the first version while Leen changes names.
      await meiPage.getByText("Fix Safari pay click").first().click();
      await expect(meiEditor).toContainText("Second revision marker");
      await meiPage.getByRole("button", { name: "More actions" }).click();
      await meiPage.getByRole("menuitem", { name: "Earlier versions" }).click();
      const otherPanel = meiPage.getByRole("complementary", { name: "Earlier versions" });
      const otherFirst = otherPanel.getByRole("listitem").last();
      await otherFirst.getByRole("button").first().click();
      await expect(otherFirst.getByRole("button", { pressed: true })).toBeVisible();
      await meiPage.setViewportSize({ width: 1440, height: 200 });
      await otherFirst.scrollIntoViewIfNeeded();
      const listScroll = () =>
        otherPanel.getByRole("list").evaluate((el) => el.parentElement?.scrollTop);
      await expect.poll(listScroll).toBeGreaterThan(0);
      const beforeNaming = await listScroll();
      const nameField = historyPanel.getByRole("textbox", { name: "Name of this version" });
      const nowRow = revisionOptions.first();
      await nowRow.getByRole("button", { name: /^Now/ }).focus();
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
      await expect(nameField).toBeFocused();
      await nameField.fill("x".repeat(81));
      await expect(historyPanel.getByRole("alert")).toContainText("80");
      await nameField.fill("Before the new checkout");
      await recordDesignShot(page, {
        board: "DeskTaskDetail",
        state: { platform: "web", state: "history-name-now", width: "wide" },
        theme: "light",
      });
      await nameField.press("Escape");
      await expect(nameField).toHaveCount(0);
      await nowRow.getByRole("button", { name: "Name this version" }).click();
      await nameField.fill("Before the new checkout");
      await nameField.press("Enter");
      await expect(otherPanel).toContainText("Before the new checkout");
      await expect(otherPanel.getByRole("listitem")).toHaveCount(3);
      const oldest = revisionOptions.last();
      await oldest.getByRole("button").first().click();
      await expect(page.getByRole("document", { name: "Version preview" })).toBeVisible();
      await oldest.hover();
      await oldest.getByRole("button", { name: "Name this version" }).click();
      await recordDesignShot(page, {
        board: "DeskTaskDetail",
        state: { platform: "web", state: "history-name", width: "wide" },
        theme: "light",
      });
      await nameField.fill("  Before   checkout ");
      await page.route("**/revisions/*/name", (route) => route.fulfill({ status: 503 }), {
        times: 1,
      });
      await nameField.press("Enter");
      await expect(historyPanel.getByRole("alert")).toContainText("Not saved");
      await expect(nameField).toHaveValue("  Before   checkout ");
      await nameField.press("Enter");
      await expect(otherFirst.getByRole("button", { pressed: true })).toContainText(
        "Before checkout",
      );
      await oldest.hover();
      await oldest.getByRole("button", { name: "Rename this version" }).click();
      await nameField.fill("Safari release");
      await nameField.press("Enter");
      await expect(otherFirst.getByRole("button", { pressed: true })).toContainText(
        "Safari release",
      );
      await oldest.getByRole("button", { name: "Rename this version" }).click();
      await nameField.fill("");
      await nameField.press("Enter");
      await expect(otherFirst.getByRole("button", { pressed: true })).not.toContainText(
        "Safari release",
      );
      expect(await listScroll()).toBe(beforeNaming);
      await meiPage.setViewportSize({ width: 1440, height: 900 });
      await otherPanel.getByRole("button", { name: "Close earlier versions" }).click();
      // Keep Mei's cursor in a paragraph that did not change between revisions.
      await meiEditor.locator("p", { hasText: "The pay button fails on Safari 17." }).click();
      await meiPage.keyboard.press("End");

      await revisionOptions.first().getByRole("button", { name: /^Now/ }).press("ArrowDown");
      const preview = page.getByRole("document", { name: "Version preview" });
      await expect(
        preview.getByRole("insertion").filter({ hasText: "Second revision marker" }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Back to now" }).click();
      await expect(leenEditor).toBeVisible();
      await revisionOptions.last().getByRole("button").first().click();
      const previewBanner = page.getByRole("region", { name: "Selected version" });
      await expect(previewBanner).toContainText("This is how it was");
      await expect(preview).toHaveAttribute("contenteditable", "false");
      await expect(preview.locator("ins, del")).toHaveCount(0);
      await expect(preview.getByRole("checkbox").first()).toBeChecked();
      await expect(preview.locator('img[data-slot="task-attachment-image"]')).toBeVisible();
      await expect(preview).not.toContainText("Second revision marker");

      await recordDesignShot(page, {
        board: "DeskTaskDetail",
        state: { platform: "web", state: "history", width: "wide" },
        theme: "light",
      });

      await page.route(
        "**/revisions/*/restore",
        (route) => route.fulfill({ status: 413, json: { type: "size_limit_exceeded" } }),
        { times: 1 },
      );
      await previewBanner.getByRole("button", { name: "Restore this version" }).click();
      await expect(previewBanner).toContainText("512 KB limit");
      await expect(meiEditor).toContainText("Second revision marker");
      await page.route("**/revisions/*/restore", (route) => route.fulfill({ status: 503 }), {
        times: 1,
      });
      await previewBanner.getByRole("button", { name: "Retry" }).click();
      await expect(previewBanner).toContainText("Restore was not confirmed.");
      await expect(previewBanner).toContainText("Check the text before trying again.");
      await expect(meiEditor).toContainText("Second revision marker");
      await previewBanner.getByRole("button", { name: "Retry" }).click();
      await expect(historyPanel.getByRole("button", { name: /^Now/, pressed: true })).toBeVisible();
      await expect(leenEditor).not.toContainText("Second revision marker", { timeout: 10_000 });
      await expect(leenEditor).toContainText("The pay button fails on Safari 17.");

      await expect(meiEditor).not.toContainText("Second revision marker");
      await meiPage.keyboard.type(" Still here");
      await expect(leenEditor).toContainText("The pay button fails on Safari 17. Still here");

      await expect(historyPanel.getByRole("button", { name: /^Restored from/ })).toBeVisible();
      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(leenEditor).toContainText("Second revision marker");
      await page.keyboard.press("Escape");
      await expect(historyPanel).toBeHidden();

      // 7. 512 KB size limit warning shown immediately without silent drop.
      await leenEditor.evaluate((el) => {
        const dt = new DataTransfer();
        dt.setData("text/plain", "x".repeat(520 * 1024));
        el.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: dt,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      const sizeWarning = page.locator('[data-slot="task-description-size-warning"]');
      await expect(sizeWarning).toBeVisible({ timeout: 10_000 });
      await expect(sizeWarning).toContainText("512 KB");
    } finally {
      await meiContext?.close();
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("preserves New Task rich descriptions online & offline, supports offline open Task editing vs closed unprefetched read-only notice, and streams live updates to read-only Guest", async ({
    browser,
    page,
    context,
  }) => {
    const root = mkdtempSync("/tmp/sigo-workspace-task-collab-offline-");
    const core = await startCore(join(root, "core"), "workspace-task-collab-offline");
    let localEnv: LocalEnvironment | undefined;
    let disposeService: (() => Promise<void>) | undefined;
    let meiContext: BrowserContext | undefined;
    let guestContext: BrowserContext | undefined;

    try {
      localEnv = await startLocalEnvironment({ root, coreSocket: core.socketPath });
      const { service } = await startLocalService({ webOrigin: localEnv.origin });
      disposeService = () => service.dispose();
      const d1 = await service.d1();

      const leen = await createTestAccount(d1, { name: "Leen", email: "leen2@example.com" });
      const mei = await createTestAccount(d1, { name: "Mei", email: "mei2@example.com" });
      const guest = await createTestAccount(d1, { name: "Sam Guest", email: "sam2@example.com" });

      const createdWs = await service.fetch("/v1/workspaces", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${leen.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Payments",
          key: "PAY",
          address: "payments",
          color: "tile-1",
        }),
      });
      expect(createdWs.status).toBe(201);
      const workspace = (await createdWs.json()) as { id: string; address: string };
      await addWorkspaceMember(d1, workspace.id, mei, { invitedBy: leen });
      await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", via: "link" });

      // Seed one open Task (PAY-1) and one closed Done Task (PAY-2) via markdown source.
      await createTaskViaRpc(service, leen.sessionToken, workspace.id, {
        title: "Open prefetched task",
        statusId: "status_planned",
        priority: "medium",
        assignee: { kind: "member", accountId: leen.accountId },
        descriptionSource: "markdown",
        descriptionMarkdown: "Prefetched open task body.",
      });
      await createTaskViaRpc(service, leen.sessionToken, workspace.id, {
        title: "Closed unprefetched task",
        statusId: "status_accepted",
        priority: "low",
        assignee: { kind: "member", accountId: leen.accountId },
        descriptionSource: "markdown",
        descriptionMarkdown: "Closed archived body from server.",
      });

      // Open Workspace list in Context A (Leen) — wait for tasks + background prefetch of open PAY-1.
      await openWorkspaceUrl(page, localEnv, service, leen.sessionToken, workspace.address);
      await expect(taskViewTab(page, "All tasks")).toBeVisible({ timeout: 20_000 });
      await taskViewTab(page, "All tasks").click();
      await expect(page.getByText("Open prefetched task")).toBeVisible({ timeout: 20_000 });
      // Allow background prefetch of open PAY-1 to finish caching into IndexedDB.
      await page.waitForTimeout(1_000);

      // 1. New Task description preserved online.
      await page.keyboard.press("c");
      const dialog = page.getByRole("dialog", { name: "New Task" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("textbox", { name: "Title" }).fill("Online created with description");
      await dialog
        .getByRole("textbox", { name: "Description" })
        .fill("Rich description created online.");
      await dialog.getByRole("button", { name: /Create Task/ }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByText("Online created with description")).toBeVisible({
        timeout: 10_000,
      });

      // Open the newly created Task and confirm its description is preserved.
      await page.getByText("Online created with description").click();
      const editor = page.getByRole("textbox", { name: "Description" });
      await expect(editor).toContainText("Rich description created online.", { timeout: 15_000 });
      await page.getByRole("button", { name: "Payments", exact: true }).click();

      // 2. Go offline: open Task is editable offline; unprefetched closed Task is read-only with quiet notice;
      //    and offline-created New Task description syncs automatically after reconnect!
      await context.setOffline(true);

      // Open PAY-1 (open Task, prefetched) -> editable offline!
      await page.getByText("Open prefetched task").click();
      await expect(editor).toBeVisible({ timeout: 10_000 });
      await expect(editor).toHaveAttribute("contenteditable", "true");
      await expect(editor).toContainText("Prefetched open task body.");
      await editor.click();
      await page.keyboard.press("Enter");
      await page.keyboard.type("Edited open task offline");
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Earlier versions" }).click();
      await expect(page.getByText("Earlier versions need a connection")).toBeVisible();
      await page.getByRole("button", { name: "Close earlier versions" }).click();
      await expect(editor).toContainText("Edited open task offline");
      await page.getByRole("button", { name: "Payments", exact: true }).click();

      // Expand Done group & open PAY-2 (closed, never opened on this device) -> read-only + quiet notice!
      await page.getByRole("button", { name: /Done/ }).click();
      await page.getByText("Closed unprefetched task").click();
      const closedNotice = page.locator('[data-slot="task-offline-closed-notice"]');
      await expect(closedNotice).toBeVisible({ timeout: 10_000 });
      await expect(closedNotice).toContainText("Open this closed Task online once");
      await expect(page.getByRole("region", { name: "Description" })).toContainText(
        "Closed archived body from server.",
      );
      await expect(page.getByRole("textbox", { name: "Description" })).toHaveCount(0);
      await page.getByRole("button", { name: "Payments", exact: true }).click();

      // Create a New Task while OFFLINE with a rich description.
      await page.keyboard.press("c");
      await expect(dialog).toBeVisible();
      await dialog.getByRole("textbox", { name: "Title" }).fill("Offline created task");
      await dialog
        .getByRole("textbox", { name: "Description" })
        .fill("Offline description synced on reconnect.");
      await dialog.getByRole("button", { name: /Create Task/ }).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByText("Offline created task")).toBeVisible();

      // Reconnect -> offline-created Task + its client-created Yjs description sync to CollabRoom!
      await context.setOffline(false);

      // Verify in Context B (Mei) that the offline-created Task AND its description arrived!
      meiContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const meiPage = await meiContext.newPage();
      await openWorkspaceUrl(meiPage, localEnv, service, mei.sessionToken, workspace.address);
      await expect(taskViewTab(meiPage, "All tasks")).toBeVisible({
        timeout: 20_000,
      });
      await taskViewTab(meiPage, "All tasks").click();
      await expect(meiPage.getByText("Offline created task")).toBeVisible({ timeout: 20_000 });
      await meiPage.getByText("Offline created task").click();
      await expect(meiPage.getByRole("textbox", { name: "Description" })).toContainText(
        "Offline description synced on reconnect.",
        { timeout: 20_000 },
      );

      // 3. Guest is read-only and receives live remote edits in real time!
      guestContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const guestPage = await guestContext.newPage();
      await openWorkspaceUrl(
        guestPage,
        localEnv,
        service,
        guest.sessionToken,
        workspace.address,
        "PAY-1",
      );
      const guestEditor = guestPage.getByRole("textbox", { name: "Description" });
      await expect(guestEditor).toBeVisible({ timeout: 20_000 });
      await expect(guestEditor).toHaveAttribute("contenteditable", "false");

      await guestPage.setViewportSize({ width: 800, height: 720 });
      await guestPage.route("**/revisions", (route) => route.fulfill({ status: 503 }), {
        times: 1,
      });
      await guestPage.getByRole("button", { name: "More actions" }).click();
      await guestPage.getByRole("menuitem", { name: "Earlier versions" }).click();
      const panel = guestPage.getByRole("complementary", { name: "Earlier versions" });
      await expect(panel).toContainText("Earlier versions did not load");
      // Insert one full page at the public HTTP boundary. The next cursor reads the real start.
      await guestPage.route(
        "**/revisions",
        (route) =>
          route.fulfill({
            json: {
              revisions: Array.from({ length: 50 }, (_, i) => ({
                id: "older-" + String(i),
                roomId: "task-description:demo",
                entityId: "demo",
                entityType: "task",
                revisionNumber: 100 - i,
                byteLength: 100,
                schemaVersion: 1,
                createdAt: Date.now() - i * 60000,
                editors: [{ kind: "member", accountId: "departed", name: "Noor" }],
                cause: "edit",
                restoredFromId: null,
                restoredFromCreatedAt: null,
                name: i === 0 ? "Before checkout" : null,
                changes: null,
              })),
              nextCursor: 51,
            },
          }),
        { times: 1 },
      );
      await panel.getByRole("button", { name: "Retry" }).click();
      await expect(
        panel.getByRole("button", { name: /Before checkout Noor .Former member./ }),
      ).toBeVisible();
      await expect(panel.getByRole("listitem")).toHaveCount(51);
      await expect(panel.getByRole("button", { name: /name this version/i })).toHaveCount(0);
      await panel.getByRole("listitem").last().scrollIntoViewIfNeeded();

      await panel.getByRole("button", { name: /^Versions start here/ }).click();
      await expect(panel).toBeHidden();
      await expect(guestPage.getByText(/Guests can look at versions/)).toBeVisible();
      await expect(guestPage.getByRole("button", { name: "Restore this version" })).toHaveCount(0);
      await guestPage.getByRole("button", { name: "Earlier versions", exact: true }).click();
      await expect(panel).toBeVisible();
      await guestPage.keyboard.press("Escape");
      await expect(guestEditor).toBeVisible();
      await guestPage.route(
        "**/revisions",
        (route) =>
          route.fulfill({ status: 426, json: { type: "upgrade_required", requiredVersion: 999 } }),
        { times: 1 },
      );
      await guestPage.getByRole("button", { name: "More actions" }).click();
      await guestPage.getByRole("menuitem", { name: "Earlier versions" }).click();
      await expect(panel).toContainText("Update Sigo to see earlier versions");
      await expect(panel.getByRole("button", { name: "Reload" })).toBeVisible();
      await panel.getByRole("button", { name: "Close earlier versions" }).click();

      // Owner opens PAY-1 and types a live edit -> Guest sees it in real time!
      await page.getByText("Open prefetched task").click();
      await expect(editor).toBeVisible({ timeout: 15_000 });
      await editor.click();
      await page.keyboard.press("Enter");
      await page.keyboard.type("LiveBroadcastToGuest");
      await expect(guestEditor).toContainText("LiveBroadcastToGuest", { timeout: 15_000 });
    } finally {
      await guestContext?.close();
      await meiContext?.close();
      await localEnv?.dispose();
      await disposeService?.();
      await core.stop();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
