import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  GET_DOCUMENT_QUERY,
  workspaceDocumentSchema,
} from "../../contexts/documents/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { workspaceSchema } from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";

// End-to-end acceptance tests for Workspace Documents block drag handle, block menu, local-only
// Undo/Redo across title & body, and Copy as GFM Markdown (SIGO-796, ADR-0069, Decision 0077).

const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

test.use({
  viewport: { width: 1440, height: 900 },
});

async function readTopLevelBlocks(bodyBox: Locator): Promise<
  Array<{
    readonly tag: string;
    readonly blockId: string | null;
    readonly text: string;
  }>
> {
  return bodyBox.evaluate((el) =>
    Array.from(el.children)
      .map((child) => {
        const idHolder =
          child.getAttribute("data-blockid") ??
          child.querySelector("[data-blockid]")?.getAttribute("data-blockid") ??
          null;
        const clone = child.cloneNode(true) as HTMLElement;
        clone.querySelectorAll(".sigo-collab-caret").forEach((caret) => caret.remove());
        return {
          tag: child.tagName.toLowerCase(),
          blockId: idHolder,
          text: (clone.textContent ?? "").trim(),
        };
      })
      .filter((block) => block.text.length > 0),
  );
}

async function hoverBlockAndRevealHandle(
  page: Page,
  targetBlock: Locator,
): Promise<{
  readonly handle: Locator;
  readonly addButton: Locator;
  readonly dragButton: Locator;
}> {
  const box = await targetBlock.boundingBox();
  if (!box) throw new Error("Expected visible bounding box for target block.");
  await page.mouse.move(box.x + Math.min(40, box.width / 2), box.y + Math.min(12, box.height / 2));
  const handle = page.locator('[data-slot="document-block-handle"]');
  await expect(handle).toBeVisible();
  return {
    handle,
    addButton: page.locator('[data-slot="document-block-add"]'),
    dragButton: page.locator('[data-slot="document-block-drag-handle"]'),
  };
}

test("Documents block handle, drag reorder preserving blockId, block menu, local-only Undo/Redo, and Copy as Markdown", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const site = await startAccountSite();
  const contexts: BrowserContext[] = [];

  async function openAuthedPage(
    sessionToken: string,
    url: string,
    grantClipboard = false,
  ): Promise<Page> {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      ...(grantClipboard && { permissions: ["clipboard-read", "clipboard-write"] }),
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
      body: JSON.stringify({
        name: "Engineering",
        key: "ENG",
        address: "engineering",
        color: "tile-2",
      }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = workspaceSchema.parse(await createdWs.json());
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", invitedBy: owner });

    const baseUrl = new URL("/", site.webOrigin);
    baseUrl.searchParams.set("service", service.origin.origin);
    baseUrl.searchParams.set("workspaces", workspace.id);

    // 1. Leen creates a Document with three paragraphs; Mei and read-only Guest open it.
    const leenPage = await openAuthedPage(owner.sessionToken, baseUrl.href, true);
    await leenPage.getByRole("tab", { name: "Documents", exact: true }).click();
    await leenPage.locator('[data-slot="documents-empty-create"]').click();

    const leenTitle = leenPage.getByRole("textbox", { name: "Document title" });
    const leenBody = leenPage.getByRole("textbox", { name: "Document body" });
    await leenTitle.click();
    await leenPage.keyboard.type("Block Handle Runbook");
    await leenPage.keyboard.press("Enter");
    await expect(leenBody).toBeFocused();

    await leenPage.keyboard.type("Alpha block");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("Beta block");
    await leenPage.keyboard.press("Enter");
    await leenPage.keyboard.type("Gamma block");

    await expect(leenPage).toHaveURL(/document=block-handle-runbook-[0-9a-f]{12}/);
    const docUrl = leenPage.url();
    const docShortId = (new URL(docUrl).searchParams.get("document") ?? "").split("-").at(-1) ?? "";

    const meiPage = await openAuthedPage(member.sessionToken, docUrl);
    const meiTitle = meiPage.getByRole("textbox", { name: "Document title" });
    const meiBody = meiPage.getByRole("textbox", { name: "Document body" });
    await expect(meiBody).toContainText("Gamma block", { timeout: 20_000 });

    // Verify Guest never sees the left-gutter block handle when hovering a block.
    const guestPage = await openAuthedPage(guest.sessionToken, docUrl);
    const guestBody = guestPage.getByRole("textbox", { name: "Document body" });
    await expect(guestBody).toContainText("Alpha block", { timeout: 20_000 });
    const guestAlphaBox = await guestBody.locator("p", { hasText: "Alpha block" }).boundingBox();
    expect(guestAlphaBox).not.toBeNull();
    await guestPage.mouse.move(guestAlphaBox!.x + 20, guestAlphaBox!.y + 10);
    await expect(guestPage.locator('[data-slot="document-block-handle"]')).toHaveCount(0);

    // 2. Hover "Alpha block" -> click `+` to insert a new empty paragraph below and type into it.
    const { addButton } = await hoverBlockAndRevealHandle(
      leenPage,
      leenBody.locator("p", { hasText: "Alpha block" }),
    );
    await addButton.click();
    await leenPage.keyboard.type("Inserted below alpha");

    await expect
      .poll(async () => (await readTopLevelBlocks(leenBody)).map((b) => b.text))
      .toEqual(["Alpha block", "Inserted below alpha", "Beta block", "Gamma block"]);
    await expect
      .poll(async () => (await readTopLevelBlocks(meiBody)).map((b) => b.text))
      .toEqual(["Alpha block", "Inserted below alpha", "Beta block", "Gamma block"]);

    // 3. Drag the six-dot handle of "Alpha block" below "Gamma block" and assert order + blockId stability!
    const beforeDragLeen = await readTopLevelBlocks(leenBody);
    const alphaBlockIdBefore = beforeDragLeen[0]?.blockId;
    const insertedBlockIdBefore = beforeDragLeen[1]?.blockId;
    const betaBlockIdBefore = beforeDragLeen[2]?.blockId;
    const gammaBlockIdBefore = beforeDragLeen[3]?.blockId;
    expect(alphaBlockIdBefore).toBeTruthy();
    expect(
      new Set([alphaBlockIdBefore, insertedBlockIdBefore, betaBlockIdBefore, gammaBlockIdBefore])
        .size,
    ).toBe(4);

    const { dragButton: alphaDragHandle } = await hoverBlockAndRevealHandle(
      leenPage,
      leenBody.locator("p", { hasText: "Alpha block" }),
    );
    const gammaLocator = leenBody.locator("p", { hasText: "Gamma block" });
    const gammaBox = await gammaLocator.boundingBox();
    expect(gammaBox).not.toBeNull();
    await alphaDragHandle.dragTo(gammaLocator, {
      targetPosition: { x: 40, y: Math.max(1, Math.floor(gammaBox!.height * 0.85)) },
    });

    await expect
      .poll(async () => (await readTopLevelBlocks(leenBody)).map((b) => b.text))
      .toEqual(["Inserted below alpha", "Beta block", "Gamma block", "Alpha block"]);
    await expect
      .poll(async () => (await readTopLevelBlocks(meiBody)).map((b) => b.text))
      .toEqual(["Inserted below alpha", "Beta block", "Gamma block", "Alpha block"]);

    const afterDragLeen = await readTopLevelBlocks(leenBody);
    const afterDragMei = await readTopLevelBlocks(meiBody);
    const expectedReorderedIds = [
      insertedBlockIdBefore,
      betaBlockIdBefore,
      gammaBlockIdBefore,
      alphaBlockIdBefore,
    ];
    expect(afterDragLeen.map((b) => b.blockId)).toEqual(expectedReorderedIds);
    expect(afterDragMei.map((b) => b.blockId)).toEqual(expectedReorderedIds);

    // 4. Block menu: Turn into (Callout -> Toggle -> Heading 2; Code block), Duplicate (new blockId), Delete.
    const openBlockMenuOn = async (target: Locator) => {
      const { dragButton } = await hoverBlockAndRevealHandle(leenPage, target);
      await dragButton.click();
      const menu = leenPage.getByRole("menu", { name: "Block actions" });
      await expect(menu).toBeVisible();
      return menu;
    };

    // Turn "Beta block" into Callout, verify all 11 Turn into items are listed.
    await openBlockMenuOn(leenBody.locator("p", { hasText: "Beta block" }));
    await leenPage.getByRole("menuitem", { name: "Turn into" }).click();
    const turnIntoMenu = leenPage.getByRole("menu", { name: "Turn into" });
    await expect(turnIntoMenu).toBeVisible();
    await expect(turnIntoMenu.getByRole("menuitem")).toHaveCount(11);
    await turnIntoMenu.getByRole("menuitem", { name: "Callout" }).click();

    await expect(leenBody.locator('[data-slot="collab-callout"]')).toContainText("Beta block");
    await expect(meiBody.locator('[data-slot="collab-callout"]')).toContainText("Beta block");

    // Turn Callout into Toggle.
    await openBlockMenuOn(leenBody.locator('[data-slot="collab-callout"]'));
    await leenPage.getByRole("menuitem", { name: "Turn into" }).click();
    await leenPage
      .getByRole("menu", { name: "Turn into" })
      .getByRole("menuitem", { name: "Toggle" })
      .click();

    await expect(leenBody.locator('[data-slot="collab-toggle"] summary')).toContainText(
      "Beta block",
    );
    await expect(meiBody.locator('[data-slot="collab-toggle"] summary')).toContainText(
      "Beta block",
    );

    // Turn Toggle into Heading 2.
    await openBlockMenuOn(leenBody.locator('[data-slot="collab-toggle"]'));
    await leenPage.getByRole("menuitem", { name: "Turn into" }).click();
    await leenPage
      .getByRole("menu", { name: "Turn into" })
      .getByRole("menuitem", { name: "Heading 2" })
      .click();

    await expect(leenBody.locator("h2", { hasText: "Beta block" })).toBeVisible();
    await expect(meiBody.locator("h2", { hasText: "Beta block" })).toBeVisible();

    // Turn "Gamma block" into Code block.
    await openBlockMenuOn(leenBody.locator("p", { hasText: "Gamma block" }));
    await leenPage.getByRole("menuitem", { name: "Turn into" }).click();
    await leenPage
      .getByRole("menu", { name: "Turn into" })
      .getByRole("menuitem", { name: "Code" })
      .click();

    await expect(leenBody.locator('[data-slot="collab-code-block"]')).toContainText("Gamma block");
    await expect(meiBody.locator('[data-slot="collab-code-block"]')).toContainText("Gamma block");

    // Duplicate Heading 2 -> verify original keeps its blockId and duplicate gets a distinct new blockId!
    const origHeadingId = await leenBody
      .locator("h2", { hasText: "Beta block" })
      .getAttribute("data-blockid");
    expect(origHeadingId).toBeTruthy();

    await openBlockMenuOn(leenBody.locator("h2", { hasText: "Beta block" }));
    await leenPage.getByRole("menuitem", { name: "Duplicate" }).click();

    await expect(leenBody.locator("h2", { hasText: "Beta block" })).toHaveCount(2);
    await expect(meiBody.locator("h2", { hasText: "Beta block" })).toHaveCount(2);

    const leenHeadingIds = await leenBody
      .locator("h2", { hasText: "Beta block" })
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-blockid")));
    const meiHeadingIds = await meiBody
      .locator("h2", { hasText: "Beta block" })
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-blockid")));
    expect(leenHeadingIds[0]).toBe(origHeadingId);
    expect(leenHeadingIds[1]).toBeTruthy();
    expect(leenHeadingIds[1]).not.toBe(origHeadingId);
    expect(meiHeadingIds).toEqual(leenHeadingIds);

    // Delete the duplicated Heading 2 via block menu.
    await openBlockMenuOn(leenBody.locator("h2", { hasText: "Beta block" }).nth(1));
    await leenPage.getByRole("menuitem", { name: "Delete" }).click();

    await expect(leenBody.locator("h2", { hasText: "Beta block" })).toHaveCount(1);
    await expect(meiBody.locator("h2", { hasText: "Beta block" })).toHaveCount(1);

    // 5. Concurrent editing + Local-only Undo / Redo across BOTH title and body!
    // Wait briefly beyond Yjs UndoManager's 500ms captureTimeout so new edits are clean undo steps.
    await leenPage.waitForTimeout(600);

    // Leen edits title, then Mei edits title concurrently.
    await leenTitle.click();
    await leenPage.keyboard.press("End");
    await leenPage.keyboard.insertText(" - Leen");
    await expect(meiTitle).toContainText("Block Handle Runbook - Leen");

    await meiTitle.click();
    await meiPage.keyboard.press("End");
    await meiPage.keyboard.insertText(" [Mei]");
    await expect(leenTitle).toContainText("Block Handle Runbook - Leen [Mei]");

    // Leen clicks into body (blurring title -> stopCapturing) and edits "Alpha block".
    await leenBody.locator("p", { hasText: "Alpha block" }).click();
    await leenPage.keyboard.press("End");
    await leenPage.keyboard.insertText(" (Leen body)");
    await expect(meiBody).toContainText("Alpha block (Leen body)");

    // Mei edits "Inserted below alpha" concurrently.
    await meiBody.locator("p", { hasText: "Inserted below alpha" }).click();
    await meiPage.keyboard.press("End");
    await meiPage.keyboard.insertText(" (Mei body)");
    await expect(leenBody).toContainText("Inserted below alpha (Mei body)");

    // Leen presses Undo once -> reverts ONLY Leen's body edit, NEVER Mei's body or title edits!
    await leenBody.locator("p", { hasText: "Alpha block" }).click();
    await leenPage.keyboard.press(`${MOD_KEY}+z`);

    await expect(leenBody.locator("p", { hasText: "Alpha block" })).toHaveText("Alpha block");
    await expect(leenBody).toContainText("Inserted below alpha (Mei body)");
    await expect(meiBody).not.toContainText("(Leen body)");
    await expect(meiBody).toContainText("Inserted below alpha (Mei body)");
    await expect(leenTitle).toContainText("Block Handle Runbook - Leen [Mei]");

    // Leen presses Undo a second time (still focused in body!) -> reverts ONLY Leen's title edit, keeping Mei's "[Mei]" intact!
    await leenPage.keyboard.press(`${MOD_KEY}+z`);

    await expect(leenTitle).not.toContainText(" - Leen");
    await expect(leenTitle).toContainText("[Mei]");
    await expect(meiTitle).not.toContainText(" - Leen");
    await expect(meiTitle).toContainText("[Mei]");
    await expect(meiBody).toContainText("Inserted below alpha (Mei body)");

    // Leen presses Redo twice -> restores Leen's title edit and Leen's body edit without touching Mei's edits!
    await leenPage.keyboard.press(`${MOD_KEY}+Shift+z`);
    await expect(leenTitle).toContainText(" - Leen");
    await expect(leenTitle).toContainText("[Mei]");

    await leenPage.keyboard.press(`${MOD_KEY}+Shift+z`);
    await expect(leenBody).toContainText("Alpha block (Leen body)");
    await expect(leenBody).toContainText("Inserted below alpha (Mei body)");
    await expect(meiBody).toContainText("Alpha block (Leen body)");
    await expect(meiBody).toContainText("Inserted below alpha (Mei body)");

    // 6. Copy as Markdown -> brief "Copied" confirmation + clipboard matches server GET_DOCUMENT_QUERY GFM Markdown!
    const copyMarkdownBtn = leenPage.locator('[data-slot="document-copy-markdown"]');
    await expect(copyMarkdownBtn).toBeVisible();
    await copyMarkdownBtn.click();
    await expect(copyMarkdownBtn).toHaveText("Copied");
    await expect(copyMarkdownBtn).toHaveAttribute("data-copied", "true");

    const copiedMarkdown = await leenPage.evaluate(() => navigator.clipboard.readText());
    expect(copiedMarkdown).toContain("Inserted below alpha (Mei body)");
    expect(copiedMarkdown).toContain("## Beta block");
    expect(copiedMarkdown).toContain("```\nGamma block\n```");
    expect(copiedMarkdown).toContain("Alpha block (Leen body)");

    const ownerClient = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => owner.sessionToken,
    });
    const docs = (await ownerClient.query({ type: "documents.list", payload: null }))
      .result as Array<{ id: string; shortId: string }>;
    const currentDoc = docs.find((doc) => doc.shortId === docShortId);
    expect(currentDoc).toBeDefined();

    await expect
      .poll(
        async () => {
          const res = await ownerClient.query({
            type: GET_DOCUMENT_QUERY,
            payload: currentDoc!.id,
          });
          return workspaceDocumentSchema.parse(res.result).markdown;
        },
        { timeout: 12_000 },
      )
      .toBe(copiedMarkdown);
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await site.dispose();
  }
});
