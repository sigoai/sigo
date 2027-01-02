import {
  expect,
  test,
  type BrowserContext,
  type Page,
  type WebSocketRoute,
} from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  GET_DOCUMENT_QUERY,
  createDocumentId,
  documentShortIdFromId,
  workspaceDocumentSchema,
} from "../../contexts/documents/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

// End-to-end acceptance tests for always-visible sync status, local-first sync-error recovery,
// local persistence save-error pause/resume, and 512 KB approaching + over-limit guards (SIGO-798,
// ADR-0069, Decision 0077).

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

async function captureDocumentSyncDesign(
  page: Page,
  state: "offline" | "sync-error" | "save-error",
  options?: { readonly captureBarPending?: boolean },
) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
    );
    await recordDesignShot(page, {
      board: "DeskWorkspaceDocuments",
      state: { platform: "web", state },
      theme,
    });
    if (options?.captureBarPending) {
      await recordDesignShot(page.locator('[data-slot="workspace-top-bar"]'), {
        board: "DeskWorkspaceBar",
        state: {
          platform: "web",
          tab: "documents",
          menu: "closed",
          workspace: "payments",
          primary: "true",
          offline: "false",
          pending: "true",
          guest: "false",
        },
        theme,
      });
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function pastePlainTextIntoBody(page: Page, text: string): Promise<void> {
  await page.evaluate((payload) => {
    const editor = document.querySelector('[data-slot="document-body-editor"]');
    if (!(editor instanceof HTMLElement)) {
      throw new Error("Document body editor element not found");
    }
    editor.focus();
    const dt = new DataTransfer();
    dt.setData("text/plain", payload);
    const event = new ClipboardEvent("paste", {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    editor.dispatchEvent(event);
  }, text);
}

test("Documents sync status: online pending, offline, non-blocking sync-error + Retry, save-error pause/resume, and 512 KB guards", async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const site = await startAccountSite();
  const contexts: BrowserContext[] = [];

  async function createAuthedPage(sessionToken: string): Promise<{
    readonly context: BrowserContext;
    readonly page: Page;
  }> {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
    });
    contexts.push(context);
    const page = await context.newPage();
    await signInAs(page, site.service, sessionToken);
    return { context, page };
  }

  try {
    const { service } = site;
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen" });
    const member = await createTestAccount(d1, { name: "Mei" });

    const createdWs = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = workspaceSchema.parse(await createdWs.json());
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });

    const ownerClient = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => owner.sessionToken,
    });

    // Seed tree matching DeskWorkspaceDocuments for crisp design comparisons.
    const gettingStartedId = createDocumentId();
    const paymentsId = createDocumentId();
    const runbookId = createDocumentId();
    const drillNotesId = createDocumentId();
    const refundId = createDocumentId();

    for (const item of [
      { id: gettingStartedId, title: "Getting started" },
      { id: paymentsId, title: "Payments" },
      { id: runbookId, title: "Checkout runbook", parentId: paymentsId },
      { id: drillNotesId, title: "Safari drill notes", parentId: runbookId },
      { id: refundId, title: "Refund policy", parentId: paymentsId },
    ]) {
      await ownerClient.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_DOCUMENT_MUTATION,
        payload: item,
      });
    }

    const runbookShortId = documentShortIdFromId(runbookId);
    const runbookUrl = new URL("/", site.webOrigin);
    runbookUrl.searchParams.set("service", service.origin.origin);
    runbookUrl.searchParams.set("workspaces", workspace.id);
    runbookUrl.searchParams.set("document", `checkout-runbook-${runbookShortId}`);

    const { context: leenContext, page: leenPage } = await createAuthedPage(owner.sessionToken);
    const { page: meiPage } = await createAuthedPage(member.sessionToken);

    // Control CollabRoom WebSocket on Leen's page to simulate online sync failures cleanly.
    let failCollabWs = false;
    let activeRoomWs: WebSocketRoute | null = null;
    await leenPage.routeWebSocket(/\/v1\/workspaces\/[^/]+\/rooms\//, (ws) => {
      if (failCollabWs) {
        void ws.close({ code: 1011, reason: "Simulated sync outage" });
        return;
      }
      activeRoomWs = ws;
      ws.connectToServer();
    });

    // Workspace mutations travel on the sync WebSocket, so holding the frames it sends keeps a
    // mutation pending for as long as the assertions need.
    let heldSyncFrames: (() => void)[] | null = null;
    await leenPage.routeWebSocket(/\/v1\/workspaces\/[^/]+\/sync(\?|$)/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => {
        const forward = () => server.send(message);
        if (heldSyncFrames) heldSyncFrames.push(forward);
        else forward();
      });
    });

    await leenPage.goto(runbookUrl.href);
    await meiPage.goto(runbookUrl.href);

    const titleBox = leenPage.getByRole("textbox", { name: "Document title" });
    const bodyBox = leenPage.getByRole("textbox", { name: "Document body" });
    const meiBody = meiPage.getByRole("textbox", { name: "Document body" });
    const topBarStatus = leenPage.locator('[data-slot="workspace-offline-status"]');

    await expect(titleBox).toHaveText("Checkout runbook");
    await expect(topBarStatus).toHaveCount(0);

    // Seed readable initial content and confirm Mei's presence avatar is visible while online.
    await bodyBox.click();
    await leenPage.keyboard.type("Steps to ship and roll back the Safari checkout flow.");
    await expect(meiBody).toContainText("Steps to ship and roll back the Safari checkout flow.");
    await expect(
      leenPage.locator('[data-slot="document-presence-avatar"][data-presence-name="Mei"]'),
    ).toBeVisible();

    // 1. Online pending (`N changes pending` in WorkspaceOfflineStatus without Offline prefix or error banner).
    heldSyncFrames = [];
    await leenPage.locator('[data-slot="document-tree-new"]').click();
    await expect(topBarStatus).toBeVisible();
    await expect(topBarStatus).toHaveAttribute("data-state", "pending");
    await expect(topBarStatus).toHaveText("1 change pending");
    await expect(leenPage.locator('[data-slot="document-sync-error-banner"]')).toHaveCount(0);

    const held = heldSyncFrames;
    heldSyncFrames = null;
    for (const forward of held) forward();
    await expect(topBarStatus).toHaveCount(0, { timeout: 10_000 });

    // Return to Checkout runbook for offline, sync-error, save-error, and size-limit flows.
    await leenPage
      .getByRole("tree", { name: "Document tree" })
      .getByRole("button", { name: "Checkout runbook", exact: true })
      .click();
    await expect(titleBox).toHaveText("Checkout runbook");
    await expect(bodyBox).toContainText("Steps to ship and roll back the Safari checkout flow.");

    // 2. Offline mode: Offline · N changes pending, offline tree note, presence hidden, editing continues locally.
    await leenContext.setOffline(true);
    await expect(topBarStatus).toBeVisible();
    await expect(topBarStatus).toHaveAttribute("data-state", "offline");
    await expect(leenPage.locator('[data-slot="document-presence-stack"]')).toHaveCount(0);
    await expect(leenPage.locator('[data-slot="document-tree-offline-note"]')).toHaveText(
      "Offline. Showing the Documents kept in this browser.",
    );
    await expect(leenPage.locator('[data-slot="document-sync-error-banner"]')).toHaveCount(0);

    await bodyBox.click();
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("Offline checklist note.");
    await expect(topBarStatus).toContainText(/Offline \u00B7 \d+ changes? pending/);
    await captureDocumentSyncDesign(leenPage, "offline");

    // Reconnect from offline -> edits sync to Mei and bar returns to quiet.
    await leenContext.setOffline(false);
    await expect(topBarStatus).toHaveCount(0, { timeout: 10_000 });
    await expect(meiBody).toContainText("Offline checklist note.", { timeout: 10_000 });

    // 3. Simulated online sync failure: non-blocking sync-error banner, editing continues, Retry syncs & clears.
    failCollabWs = true;
    expect(activeRoomWs).not.toBeNull();
    await activeRoomWs!.close({ code: 1011, reason: "Simulated sync outage" });

    const syncBanner = leenPage.locator('[data-slot="document-sync-error-banner"]');
    await expect(syncBanner).toBeVisible({ timeout: 10_000 });
    await expect(syncBanner).toContainText(
      "Keep editing. Changes are saved in this browser and sync when you retry.",
    );
    await expect(syncBanner.getByRole("button", { name: /dismiss|close/i })).toHaveCount(0);
    await expect(leenPage.locator('[data-slot="document-presence-stack"]')).toHaveCount(0);

    // User keeps editing smoothly without interruption; count follows unsynced changes.
    await bodyBox.click();
    await leenPage.keyboard.press("Enter");
    await pastePlainTextIntoBody(leenPage, "Local edit 1 during sync outage. ");
    await expect(syncBanner).toContainText(/\d+ changes? not synced/);
    await expect(topBarStatus).toHaveAttribute("data-state", "pending");
    await expect(topBarStatus).toContainText(/\d+ changes? pending/);
    const countAfterFirst = Number((await topBarStatus.textContent())?.match(/(\d+)/)?.[1] ?? "0");
    expect(countAfterFirst).toBeGreaterThanOrEqual(1);

    await pastePlainTextIntoBody(leenPage, "Local edit 2 during sync outage.");
    await expect
      .poll(async () => Number((await topBarStatus.textContent())?.match(/(\d+)/)?.[1] ?? "0"))
      .toBeGreaterThan(countAfterFirst);
    await expect(bodyBox).toContainText("Local edit 2 during sync outage.");

    await captureDocumentSyncDesign(leenPage, "sync-error", { captureBarPending: true });

    // Click Retry -> syncs all local edits, banner clears, pending count returns to 0. The page also
    // reconnects on its own, so the outage has to last until the click: ending it earlier lets the
    // banner clear itself before there is anything to click.
    await leenPage.exposeFunction("endSyncOutage", () => {
      failCollabWs = false;
    });
    const retry = syncBanner.getByRole("button", { name: "Retry" });
    await retry.evaluate((button) => {
      const page = globalThis as unknown as { endSyncOutage: () => Promise<void> };
      button.addEventListener("click", () => void page.endSyncOutage(), { once: true });
    });
    await retry.click();
    await expect(syncBanner).toHaveCount(0, { timeout: 10_000 });
    await expect(topBarStatus).toHaveCount(0, { timeout: 10_000 });
    await expect(meiBody).toContainText("Local edit 2 during sync outage.", { timeout: 10_000 });

    await expect
      .poll(
        async () => {
          const res = await ownerClient.query({
            type: GET_DOCUMENT_QUERY,
            payload: runbookId,
          });
          return workspaceDocumentSchema.parse(res.result).markdown;
        },
        { timeout: 10_000 },
      )
      .toContain("Local edit 2 during sync outage.");

    // 4. Simulated local storage full (`QuotaExceededError`): save-error banner pauses & dims editor until Retry.
    await leenPage.evaluate(() => {
      const target = globalThis as unknown as {
        __sigoQuotaFull?: boolean;
        __sigoOrigIdbPut?: typeof IDBObjectStore.prototype.put;
      };
      target.__sigoQuotaFull = true;
      if (!target.__sigoOrigIdbPut) {
        const origPut = IDBObjectStore.prototype.put;
        target.__sigoOrigIdbPut = origPut;
        IDBObjectStore.prototype.put = function putPatched(
          this: IDBObjectStore,
          value: unknown,
          key?: IDBValidKey,
        ) {
          if (target.__sigoQuotaFull && this.name === "documents") {
            throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
          }
          return key === undefined ? origPut.call(this, value) : origPut.call(this, value, key);
        };
      }
    });

    await bodyBox.click();
    await leenPage.keyboard.type("!");

    const saveBanner = leenPage.locator('[data-slot="document-save-error-banner"]');
    await expect(saveBanner).toBeVisible({ timeout: 10_000 });
    await expect(saveBanner).toHaveAttribute("role", "alert");
    await expect(saveBanner).toContainText("Changes cannot be saved");
    await expect(saveBanner).toContainText("Editing is paused. Storage in this browser is full.");
    await expect(topBarStatus).toHaveAttribute("data-state", "pending");
    await expect(leenPage.locator('[data-slot="document-presence-stack"]')).toHaveCount(0);

    const editorContent = leenPage.locator('[data-slot="document-editor-content"]');
    await expect(editorContent).toHaveAttribute("data-paused", "true");
    await expect(bodyBox).toHaveAttribute("contenteditable", "false");
    await expect(titleBox).toHaveAttribute("contenteditable", "false");

    // Typing while paused is rejected.
    const textWhilePaused = await bodyBox.textContent();
    await leenPage.keyboard.type("SHOULD_NOT_APPEAR");
    expect(await bodyBox.textContent()).toBe(textWhilePaused);

    await captureDocumentSyncDesign(leenPage, "save-error");

    // Free storage and click Retry -> save succeeds, banner disappears, editor resumes editing.
    await leenPage.evaluate(() => {
      (globalThis as unknown as { __sigoQuotaFull?: boolean }).__sigoQuotaFull = false;
    });
    await saveBanner.getByRole("button", { name: "Retry" }).click();
    await expect(saveBanner).toHaveCount(0, { timeout: 10_000 });
    await expect(editorContent).not.toHaveAttribute("data-paused", "true");
    await expect(bodyBox).toHaveAttribute("contenteditable", "true");

    await bodyBox.click();
    await leenPage.keyboard.type(" Resumed after storage freed.");
    await expect(bodyBox).toContainText("Resumed after storage freed.");

    // 5. Approaching & exceeding 512 KB size limit: clear warning near 512 KB and rejection when over limit.
    await pastePlainTextIntoBody(leenPage, " " + "k".repeat(420 * 1024));
    const approachingBanner = leenPage.locator('[data-slot="document-size-approaching-banner"]');
    await expect(approachingBanner).toBeVisible({ timeout: 10_000 });
    await expect(approachingBanner).toContainText("Approaching the 512 KB size limit");
    await expect(approachingBanner).toContainText(/KB of 512 KB used/);

    // Attempt to paste another 150 KB -> rejected with over-limit alert and sentinel text absent.
    await pastePlainTextIntoBody(leenPage, "OVERLIMIT_REJECTED_SENTINEL " + "z".repeat(150 * 1024));
    const exceededBanner = leenPage.locator('[data-slot="document-size-exceeded-banner"]');
    await expect(exceededBanner).toBeVisible({ timeout: 10_000 });
    await expect(exceededBanner).toHaveAttribute("role", "alert");
    await expect(exceededBanner).toContainText("Document size limit reached");
    await expect(exceededBanner).toContainText(
      "This Document has reached the 512 KB size limit. Remove content before adding more.",
    );
    await expect(bodyBox).not.toContainText("OVERLIMIT_REJECTED_SENTINEL");
  } finally {
    await Promise.all(contexts.map((context) => context.close().catch(() => undefined)));
    await site.dispose();
  }
});
