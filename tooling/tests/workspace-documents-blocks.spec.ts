import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  GET_DOCUMENT_QUERY,
  workspaceDocumentSchema,
} from "../../contexts/documents/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

// End-to-end acceptance tests for Workspace Documents complete block set (SIGO-795, ADR-0069, Decision 0077):
// `/` command menu (`slash` design shots), all block types via `/` + Markdown shortcuts syncing live across two contexts,
// Shiki syntax highlighting, Toggle collapse/expand (including read-only Guest), Callout variant switching,
// Table row/column add/delete, image paste & drag-drop upload with visible progress + Guest 403, and paste preservation.

// Valid 1x1 PNG pixel fixture for attachment paste/drop upload tests.
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=";

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

async function captureSlashDesign(page: Page) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
    );
    await recordDesignShot(page, {
      board: "DeskWorkspaceDocuments",
      state: { platform: "web", state: "slash" },
      theme,
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

async function dispatchFileClipboardOrDrop(
  page: Page,
  selector: string,
  eventType: "paste" | "drop",
  filename: string,
  base64Png: string,
): Promise<void> {
  await page.locator(selector).evaluate(
    (el, payload) => {
      const binary = atob(payload.base64Png);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const file = new File([bytes], payload.filename, { type: "image/png" });
      const dt = new DataTransfer();
      dt.items.add(file);
      const rect = el.getBoundingClientRect();
      const event =
        payload.eventType === "paste"
          ? new ClipboardEvent("paste", {
              bubbles: true,
              cancelable: true,
              clipboardData: dt,
            })
          : new DragEvent("drop", {
              bubbles: true,
              cancelable: true,
              clientX: Math.round(rect.left + 40),
              clientY: Math.round(rect.top + 40),
              dataTransfer: dt,
            });
      el.dispatchEvent(event);
    },
    { eventType, filename, base64Png },
  );
}

async function dispatchTextPaste(
  page: Page,
  selector: string,
  data: { readonly html?: string; readonly text?: string },
): Promise<void> {
  await page.locator(selector).evaluate((el, payload) => {
    const dt = new DataTransfer();
    if (payload.text !== undefined) dt.setData("text/plain", payload.text);
    if (payload.html !== undefined) dt.setData("text/html", payload.html);
    const event = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    el.dispatchEvent(event);
  }, data);
}

test("Documents complete block set, slash menu, Markdown shortcuts, tables, image uploads, and paste preservation", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const site = await startAccountSite();
  const contexts: BrowserContext[] = [];

  async function openAuthedPage(sessionToken: string, url: string): Promise<Page> {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
    });
    contexts.push(context);
    const page = await context.newPage();
    await signInAs(page, site.service, sessionToken);
    await page.goto(url);
    return page;
  }

  try {
    const { service } = site;
    const d1 = await service.d1();
    const owner = await createTestAccount(d1, { name: "Leen" });
    const member = await createTestAccount(d1, { name: "Mei" });
    const guest = await createTestAccount(d1, { name: "Guest" });

    const createdWs = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = workspaceSchema.parse(await createdWs.json());
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", invitedBy: owner });

    const baseUrl = new URL("/", site.webOrigin);
    baseUrl.searchParams.set("service", service.origin.origin);
    baseUrl.searchParams.set("workspaces", workspace.id);

    // 1. Create a Document ("Payments" -> "Checkout runbook") and seed intro + Callout so the `slash` screenshot matches DeskWorkspaceDocuments.
    const leenPage = await openAuthedPage(owner.sessionToken, baseUrl.href);
    await leenPage.getByRole("tab", { name: "Documents", exact: true }).click();
    await leenPage.locator('[data-slot="documents-empty-create"]').click();

    const titleBox = leenPage.getByRole("textbox", { name: "Document title" });
    const bodyBox = leenPage.getByRole("textbox", { name: "Document body" });
    await titleBox.click();
    await leenPage.keyboard.type("Payments");

    await leenPage.getByRole("button", { name: "Add a Document inside Payments" }).click();
    await titleBox.click();
    await leenPage.keyboard.type("Checkout runbook");
    await leenPage.keyboard.press("Enter");
    await expect(bodyBox).toBeFocused();

    // Intro paragraph + Callout via `/` menu.
    await leenPage.keyboard.type("Steps to ship and roll back the Safari checkout flow.");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("/callout");
    const slashMenu = leenPage.getByRole("menu", { name: "Insert block" });
    await expect(slashMenu).toBeVisible();
    await expect(slashMenu.getByRole("menuitem", { name: /Callout/ })).toBeVisible();
    await expect(slashMenu.getByRole("menuitem")).toHaveCount(1);
    await leenPage.keyboard.press("Enter");
    await expect(slashMenu).toBeHidden();
    await leenPage.keyboard.type("Roll back only with a second person on the call.");
    // Exit callout into a fresh empty paragraph (Enter twice -> lift out or click below / Shift+Enter -> Backspace).
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.press("Backspace");

    // 2. Open full `/` command menu at start of an empty block and verify groups, shortcuts, descriptions, and `slash` design shot.
    await leenPage.keyboard.type("/");
    await expect(slashMenu).toBeVisible();
    await expect(slashMenu.getByRole("group", { name: "Text" })).toBeVisible();
    await expect(slashMenu.getByRole("group", { name: "Lists" })).toBeVisible();
    await expect(slashMenu.getByRole("group", { name: "Blocks" })).toBeVisible();
    await expect(slashMenu.getByRole("menuitem")).toHaveCount(14);
    await expect(slashMenu.locator('[data-slot="document-slash-description"]')).toHaveText(
      "Plain body text",
    );

    // Capture 2x light & dark `slash` screenshots against DeskWorkspaceDocuments.
    await captureSlashDesign(leenPage);

    // Keyboard navigation (`ArrowDown`) updates active item & description; `Esc` closes cleanly.
    await leenPage.keyboard.press("ArrowDown");
    await expect(slashMenu.locator('[data-slot="document-slash-description"]')).toHaveText(
      "Large section heading",
    );
    await leenPage.keyboard.press("Escape");
    await expect(slashMenu).toBeHidden();
    // Delete the literal `/` left behind after Esc.
    await leenPage.keyboard.press("Backspace");

    // 3. Create every block type via Markdown shortcuts and `/` menu, verifying live sync in Mei's browser context.
    await expect(leenPage).toHaveURL(/document=checkout-runbook-[0-9a-f]{12}/);
    const runbookUrl = leenPage.url();
    const runbookShortId =
      (new URL(runbookUrl).searchParams.get("document") ?? "").split("-").at(-1) ?? "";

    const meiPage = await openAuthedPage(member.sessionToken, runbookUrl);
    const meiBody = meiPage.getByRole("textbox", { name: "Document body" });
    await expect(meiBody).toContainText("Roll back only with a second person on the call.");

    // Switch Callout variant from NOTE -> TIP and verify sync.
    await leenPage.getByRole("button", { name: "Callout type: Note" }).click();
    await expect(leenPage.locator('[data-slot="collab-callout"]')).toHaveAttribute(
      "data-callout-variant",
      "TIP",
    );
    await expect(meiPage.locator('[data-slot="collab-callout"]')).toHaveAttribute(
      "data-callout-variant",
      "TIP",
    );

    // Refocus the trailing empty paragraph in Leen's body editor.
    await bodyBox.locator("> p").last().click();

    // Markdown shortcuts: `# `, `## `, `### `, `- `, `1. `, `[] `, `> `, ```` ```ts ````, `---`
    await leenPage.keyboard.type("# Section H1");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("## Section H2");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("### Section H3");
    await leenPage.keyboard.press("Enter");

    await leenPage.keyboard.type("- Bullet item");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.press("Enter");

    await leenPage.keyboard.type("1. Ordered item");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.press("Enter");

    await leenPage.keyboard.type("[] Todo item");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.press("Enter");

    await leenPage.keyboard.type("> Quoted line");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.press("Backspace");

    await leenPage.keyboard.type("```ts");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("export const ready = true;");
    // Exit code block with triple Enter.
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.press("Enter");

    // Divider shortcut `---`
    await leenPage.keyboard.type("---");

    // Toggle via `/` menu.
    await leenPage.keyboard.type("/toggle");
    await expect(slashMenu).toBeVisible();
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("Why we roll back first");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("Recovery is faster than live debugging.");

    // Verify Shiki syntax highlighting inside code block (`export` / `const` highlighted as keyword).
    await expect(
      leenPage.locator('[data-slot="collab-code-block"] [data-syntax-role="keyword"]').first(),
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      meiPage.locator('[data-slot="collab-code-block"] [data-syntax-role="keyword"]').first(),
    ).toBeVisible({ timeout: 10_000 });

    // Verify ALL blocks synced to Mei!
    await expect(meiBody.locator("h1", { hasText: "Section H1" })).toBeVisible();
    await expect(meiBody.locator("h2", { hasText: "Section H2" })).toBeVisible();
    await expect(meiBody.locator("h3", { hasText: "Section H3" })).toBeVisible();
    await expect(
      meiBody.locator("ul:not([data-type='taskList']) li", { hasText: "Bullet item" }),
    ).toBeVisible();
    await expect(meiBody.locator("ol li", { hasText: "Ordered item" })).toBeVisible();
    await expect(
      meiBody.locator("ul[data-type='taskList'] li", { hasText: "Todo item" }),
    ).toBeVisible();
    await expect(meiBody.locator("blockquote", { hasText: "Quoted line" })).toBeVisible();
    await expect(meiBody.locator("hr")).toBeVisible();
    await expect(meiBody.locator('[data-slot="collab-toggle"] summary')).toContainText(
      "Why we roll back first",
    );
    await expect(meiBody.locator('[data-slot="collab-toggle"]')).toContainText(
      "Recovery is faster than live debugging.",
    );

    // Collapse & expand Toggle locally (does not mutate peer).
    await leenPage.getByRole("button", { name: "Collapse toggle" }).click();
    await expect(leenPage.locator('[data-slot="collab-toggle"]')).toHaveAttribute(
      "data-open",
      "false",
    );
    await leenPage.getByRole("button", { name: "Expand toggle" }).click();
    await expect(leenPage.locator('[data-slot="collab-toggle"]')).toHaveAttribute(
      "data-open",
      "true",
    );

    // 4. Insert a Table via `/` menu and verify row/column add & delete controls sync to Mei!
    await bodyBox.locator('[data-slot="collab-toggle"]').getByText("Recovery is faster").click();
    await leenPage.keyboard.press("End");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("/table");
    await expect(slashMenu).toBeVisible();
    await leenPage.keyboard.press("Enter");

    const tableControls = leenPage.getByRole("toolbar", { name: "Table controls" });
    await expect(tableControls).toBeVisible();
    await leenPage.keyboard.type("Area");
    await leenPage.keyboard.press("Tab");
    await leenPage.keyboard.type("Owner");
    // Move into body row 2, column 3 so adding/deleting rows & columns preserves header cells.
    await leenPage.locator("table tr").nth(1).locator("td").nth(2).click();
    await leenPage.keyboard.type("payments");

    // Default table is 3 rows x 3 cols -> Add row -> 4 rows, Add column -> 4 cols -> Delete row -> 3 rows, Delete column -> 3 cols.
    await expect(leenPage.locator("table tr")).toHaveCount(3);
    await expect(leenPage.locator("table tr").first().locator("th, td")).toHaveCount(3);

    await tableControls.getByRole("button", { name: "Row", exact: true }).click();
    await expect(leenPage.locator("table tr")).toHaveCount(4);
    await expect(meiBody.locator("table tr")).toHaveCount(4);

    await tableControls.getByRole("button", { name: "Column", exact: true }).click();
    await expect(leenPage.locator("table tr").first().locator("th, td")).toHaveCount(4);
    await expect(meiBody.locator("table tr").first().locator("th, td")).toHaveCount(4);

    // Move to the newly added trailing row/column before deleting them.
    await leenPage.locator("table tr").nth(3).locator("td").nth(3).click();
    await tableControls.getByRole("button", { name: "Delete row" }).click();
    await expect(leenPage.locator("table tr")).toHaveCount(3);
    await expect(meiBody.locator("table tr")).toHaveCount(3);

    await leenPage.locator("table tr").nth(1).locator("td").nth(3).click();
    await tableControls.getByRole("button", { name: "Delete column" }).click();
    await expect(leenPage.locator("table tr").first().locator("th, td")).toHaveCount(3);
    await expect(meiBody.locator("table tr").first().locator("th, td")).toHaveCount(3);

    // 5. Image paste & drag-drop upload with visible progress indicator + peer sync + Guest 403.
    // Move cursor outside table by clicking the intro paragraph end.
    await bodyBox.getByText("Steps to ship").click();
    await leenPage.keyboard.press("End");
    await leenPage.keyboard.press("Enter");

    // Hold the first upload briefly so we can assert the visible upload progress card.
    let releaseUpload: () => void = () => undefined;
    const uploadHeld = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    let interceptedOnce = false;
    await leenPage.route("**/v1/workspaces/*/attachments", async (route) => {
      if (!interceptedOnce && route.request().method() === "POST") {
        interceptedOnce = true;
        await uploadHeld;
      }
      await route.continue();
    });

    await dispatchFileClipboardOrDrop(
      leenPage,
      '[data-slot="document-body-editor"]',
      "paste",
      "pasted-diagram.png",
      SAMPLE_PNG_BASE64,
    );

    const uploadingCard = leenPage.locator('[data-slot="task-attachment-uploading"]');
    await expect(uploadingCard).toBeVisible();
    await expect(uploadingCard).toContainText("pasted-diagram.png");
    await expect(uploadingCard).toContainText(/Uploading \d+%/);

    releaseUpload();
    await expect(uploadingCard).toBeHidden();
    await expect(
      leenPage.locator('[data-slot="task-attachment-image"][alt="pasted-diagram.png"]'),
    ).toBeVisible();
    await expect(
      meiPage.locator('[data-slot="task-attachment-image"][alt="pasted-diagram.png"]'),
    ).toBeVisible();

    // Drag-and-drop second image file.
    await dispatchFileClipboardOrDrop(
      leenPage,
      '[data-slot="document-body-editor"]',
      "drop",
      "dropped-flow.png",
      SAMPLE_PNG_BASE64,
    );
    await expect(
      leenPage.locator('[data-slot="task-attachment-image"][alt="dropped-flow.png"]'),
    ).toBeVisible();
    await expect(
      meiPage.locator('[data-slot="task-attachment-image"][alt="dropped-flow.png"]'),
    ).toBeVisible();

    // 6. Paste preservation: unsupported HTML embed preserves plain text, and Markdown plain text parses into Callout.
    await bodyBox.getByText("Steps to ship").click();
    await leenPage.keyboard.press("End");
    await leenPage.keyboard.press("Enter");
    await dispatchTextPaste(leenPage, '[data-slot="document-body-editor"]', {
      html: '<iframe src="https://figma.com/embed/1" title="Figma checkout flow"></iframe><custom-widget>Fallback widget copy</custom-widget>',
      text: "Fallback widget copy",
    });
    await expect(bodyBox).toContainText("Figma checkout flow");
    await expect(bodyBox).toContainText("Fallback widget copy");

    await leenPage.keyboard.press("Enter");
    await dispatchTextPaste(leenPage, '[data-slot="document-body-editor"]', {
      text: "> [!WARNING]\n> Rotate sandbox keys before deploy.",
    });
    await expect(
      leenPage.locator('[data-slot="collab-callout"][data-callout-variant="WARNING"]'),
    ).toContainText("Rotate sandbox keys before deploy.");

    // 7. Guest can read & toggle collapsible sections, cannot upload attachments (API 403 + read-only UI).
    const guestPage = await openAuthedPage(guest.sessionToken, runbookUrl);
    await expect(guestPage.locator('[data-slot="collab-toggle"] summary')).toContainText(
      "Why we roll back first",
    );
    await guestPage.getByRole("button", { name: "Collapse toggle" }).click();
    await expect(guestPage.locator('[data-slot="collab-toggle"]')).toHaveAttribute(
      "data-open",
      "false",
    );

    const guestUploadRes = await fetch(
      `${service.origin.origin}/v1/workspaces/${workspace.id}/attachments`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${guest.sessionToken}`,
          "Content-Type": "image/png",
          "X-Filename": "guest.png",
        },
        body: new Uint8Array(Buffer.from(SAMPLE_PNG_BASE64, "base64")),
      },
    );
    expect(guestUploadRes.status).toBe(403);

    // 8. Verify derived GFM Markdown persisted in `WorkspaceStore` after `BodySettled`!
    const ownerClient = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => owner.sessionToken,
    });
    const listAfter = (await ownerClient.query({ type: "documents.list", payload: null }))
      .result as { id: string; shortId: string }[];
    const runbookMeta = listAfter.find((doc) => doc.shortId === runbookShortId);
    expect(runbookMeta).toBeDefined();

    await expect
      .poll(
        async () => {
          const res = await ownerClient.query({
            type: GET_DOCUMENT_QUERY,
            payload: runbookMeta!.id,
          });
          return workspaceDocumentSchema.parse(res.result).markdown;
        },
        { timeout: 12_000 },
      )
      .toEqual(
        expect.stringMatching(
          /\[!TIP\][\s\S]*# Section H1[\s\S]*```ts[\s\S]*---[\s\S]*<details>[\s\S]*<summary>Why we roll back first<\/summary>[\s\S]*\| Area/,
        ),
      );
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await site.dispose();
  }
});
