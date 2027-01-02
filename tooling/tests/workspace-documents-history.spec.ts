import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  DELETE_DOCUMENT_MUTATION,
  GET_DOCUMENT_QUERY,
  createDocumentId,
  documentShortIdFromId,
  workspaceDocumentSchema,
} from "../../contexts/documents/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  CREATE_PROJECT_MUTATION,
  workspaceSchema,
} from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

async function captureDocumentDesign(page: Page, state: "info" | "history") {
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
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("Document history, live restore and Undo", async ({ browser }) => {
  test.setTimeout(120_000);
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
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(createdWs.status).toBe(201);
    const workspace = workspaceSchema.parse(await createdWs.json());
    await addWorkspaceMember(d1, workspace.id, member, { role: "member", invitedBy: owner });
    await addWorkspaceMember(d1, workspace.id, guest, { role: "guest", invitedBy: owner });

    const baseUrl = new URL("/", site.webOrigin);
    baseUrl.searchParams.set("service", service.origin.origin);
    baseUrl.searchParams.set("workspaces", workspace.id);

    const client = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId: workspace.id,
      getToken: () => owner.sessionToken,
    });
    const id = createDocumentId();
    const projectId = crypto.randomUUID();
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_PROJECT_MUTATION,
      payload: { id: projectId, name: "Payments v2", status: "planned" },
    });
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_DOCUMENT_MUTATION,
      payload: { id, title: "Checkout runbook", projectId, icon: "rocket" },
    });
    const readDocument = async () =>
      workspaceDocumentSchema.parse(
        (await client.query({ type: GET_DOCUMENT_QUERY, payload: id })).result,
      );
    const { sortKey } = await readDocument();
    const path = `/v1/workspaces/${workspace.id}/rooms/document-body%3A${id}/document`;
    const headers = {
      Authorization: `Bearer ${member.sessionToken}`,
      "Content-Type": "application/json",
    };
    const { base } = z
      .object({ base: z.string() })
      .parse(await (await service.fetch(path, { headers })).json());
    const saved = await service.fetch(path, {
      method: "POST",
      headers,
      body: JSON.stringify({
        base,
        markdown: "## Before you ship\n\nChecks pass on staging.\n\nRelease notes",
        decisions: [],
      }),
    });
    expect(saved.status).toBe(200);
    const slug = `checkout-runbook-${documentShortIdFromId(id)}`;
    baseUrl.searchParams.set("document", slug);
    const page = await openAuthedPage(owner.sessionToken, baseUrl.href);
    const body = (p: Page) => p.getByRole("textbox", { name: "Document body" });
    const title = (p: Page) => p.getByRole("textbox", { name: "Document title" });
    const info = (p: Page) => p.getByRole("button", { name: /wrote,/ });
    const versions = (p: Page) => p.getByRole("complementary", { name: "Earlier versions" });
    const selectFirst = (p: Page) => versions(p).locator("button[aria-pressed]").last().click();
    const openVersions = async (p: Page) => {
      await info(p).click();
      await p
        .getByRole("dialog", { name: "About this Document" })
        .getByRole("button", { name: "Earlier versions" })
        .click();
    };
    await expect(body(page)).toContainText("Release notes");
    await info(page).click();
    const about = page.getByRole("dialog", { name: "About this Document" });
    await expect(about).toContainText("CreatedLeen");
    await expect(about).toContainText("Last changeMei");
    await captureDocumentDesign(page, "info");
    await page.keyboard.press("Escape");
    const peer = await openAuthedPage(member.sessionToken, baseUrl.href);
    await expect(body(peer)).toContainText("Release notes");
    const heading = body(page).getByRole("heading", { name: "Before you ship" });
    const blockId = await heading.getAttribute("data-blockid");
    if (!blockId) throw new Error("Heading needs a stable anchor.");
    await title(page).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" draft");
    await body(page).getByText("Checks pass on staging.").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Revised.");
    await expect(body(peer)).toContainText("Revised.");
    await expect(title(peer)).toContainText("draft");
    const rail = page.getByRole("complementary", { name: "Comments" });
    const commentsButton = page.getByRole("button", { name: "Comments, 1 open" });
    const closeHistory = versions(page).getByRole("button", { name: "Close earlier versions" });
    await body(page)
      .locator("p")
      .first()
      .dblclick({ position: { x: 12, y: 10 } });
    const comment = page.getByRole("button", { name: "Comment", exact: true });
    await comment.click();
    await rail.getByRole("textbox", { name: "Add a comment" }).pressSequentially("Still valid?");
    await comment.click();
    await expect(body(peer).locator('[role="mark"]')).toHaveText("Checks");
    await body(page).getByText("Release notes").click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Later addition");
    await body(page)
      .locator("p")
      .last()
      .dblclick({ position: { x: 12, y: 10 } });
    await comment.click();
    await rail.getByRole("textbox", { name: "Add a comment" }).pressSequentially("Approved");
    await comment.click();
    await rail
      .getByRole("region")
      .filter({ hasText: "Approved" })
      .getByRole("button", { name: "Resolve thread" })
      .click();
    const peerRail = peer.getByRole("complementary", { name: "Comments" });
    const showResolved = async () => {
      await expect(peerRail.getByRole("region")).toHaveCount(1);
      await expect(peerRail).toContainText("Still valid?");
      await peerRail.getByRole("button", { name: "Resolved", exact: true }).click();
      await expect(peerRail.getByRole("region")).toHaveCount(1);
      await expect(peerRail).toContainText("Approved");
      await expect(peerRail.getByRole("button", { name: "Reopen thread" })).toBeVisible();
    };
    const showOpen = () => peerRail.getByRole("button", { name: "Open", exact: true }).click();
    await commentsButton.click();
    await openVersions(page);
    await closeHistory.click();
    await expect(rail).toHaveCount(0);
    await commentsButton.click();
    const reply = rail.getByRole("textbox", { name: "Reply" });
    await reply.pressSequentially("Not sent yet");
    await body(peer).getByText("Release notes").click();
    await peer.keyboard.press("End");
    await openVersions(page);
    await expect(versions(page).getByText("Now", { exact: true })).toBeVisible();
    await expect(commentsButton).toHaveAttribute("aria-pressed", "false");
    await expect(rail).toHaveCount(0);
    await expect(body(page).locator('[role="mark"]')).toHaveCount(0);
    await selectFirst(page);
    const preview = page.getByRole("document", { name: "Version preview" });
    await expect(preview).toHaveAttribute("contenteditable", "false");
    await expect(preview.getByRole("heading", { level: 1 })).toHaveText("Checkout runbook");
    await expect(preview).toContainText("Checks pass on staging.");
    await expect(preview).not.toContainText("Revised.");
    await expect(preview.locator('[role="mark"]')).toHaveCount(0);
    await expect(rail).toHaveCount(0);
    await captureDocumentDesign(page, "history");
    await page.route("**/revisions/*/restore", (route) => route.fulfill({ status: 500 }), {
      times: 1,
    });
    await page.getByRole("button", { name: "Restore this version" }).click();
    await expect(page.getByText(/Restore was not confirmed/)).toBeVisible();
    // Let the peer edit the live body while the owner is still waiting for the HTTP response.
    let releaseResponse: () => void = () => undefined;
    const pending = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    await page.route(
      "**/revisions/*/restore",
      async (route) => {
        const response = await route.fetch();
        await pending;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    try {
      await expect(title(peer)).toHaveText("Checkout runbook");
      await expect(body(peer)).not.toContainText("Revised.");
      await expect(body(peer)).toBeFocused();
      await peer.keyboard.type(" retained");
    } finally {
      releaseResponse();
    }
    await expect(heading).toHaveAttribute("data-blockid", blockId);
    await expect(body(page)).toContainText("Release notes retained");
    await expect(body(peer).locator('[role="mark"]')).toHaveText("Checks");
    await showResolved();
    await expect(peerRail.locator("s")).toHaveText("Later");
    await expect(body(peer).locator('[role="mark"]')).toHaveCount(0);
    await showOpen();
    await expect(title(page)).toHaveText("Checkout runbook");
    await expect(page.getByRole("treeitem", { name: /Checkout runbook/ }).last()).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page).toHaveURL(new RegExp("document=" + slug));
    expect(await readDocument()).toMatchObject({
      title: "Checkout runbook",
      icon: "rocket",
      sortKey,
      parentId: null,
      projectId,
    });
    await page.route("**/revisions/*/restore", (route) => route.abort(), { times: 1 });
    await page
      .getByRole("region", { name: "Document editor" })
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(page.getByText(/Undo was not confirmed/)).toBeVisible();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(title(peer)).toContainText("draft");
    await expect(body(peer)).toContainText("Revised.");
    await expect(body(peer).locator('[role="mark"]')).toHaveText("Checks");
    await showResolved();
    await expect(body(peer).locator('[role="mark"]')).toHaveText("Later");
    await showOpen();
    await closeHistory.click();
    await expect(commentsButton).toHaveAttribute("aria-pressed", "true");
    await expect(rail).toContainText("Still valid?");
    await expect(reply).toHaveText("Not sent yet");
    await expect(body(page).locator('[role="mark"]')).toHaveText("Checks");
    await openVersions(page);
    await openVersions(peer);
    const latest = versions(page).getByRole("listitem").nth(1);
    await latest.hover();
    await latest.getByRole("button", { name: "Name this version" }).click();
    const nameField = versions(page).getByRole("textbox", { name: "Name of this version" });
    await nameField.fill("Release candidate");
    await nameField.press("Enter");
    await expect(versions(peer)).toContainText("Release candidate");
    await versions(peer)
      .getByRole("button", { name: /^Release candidate/ })
      .click();
    const peerPreview = peer.getByRole("document", { name: "Version preview" });
    await expect(peerPreview.locator("h1 ins")).toContainText("draft");
    await expect(peerPreview.locator("p ins").filter({ hasText: "Revised" })).toBeVisible();
    await peer.route("**/revisions/*/name", (route) => route.fulfill({ status: 426 }), {
      times: 1,
    });
    await versions(peer).getByRole("button", { name: "Rename this version" }).click();
    const peerName = versions(peer).getByRole("textbox", { name: "Name of this version" });
    await peerName.fill("Renamed");
    await peerName.press("Enter");
    await expect(versions(peer)).toContainText("Update Sigo to see earlier versions");
    const reader = await openAuthedPage(guest.sessionToken, baseUrl.href);
    await reader.route("**/revisions", (route) => route.abort(), { times: 1 });
    await openVersions(reader);
    await expect(versions(reader)).toContainText("Earlier versions did not load");
    await expect(versions(reader)).toContainText("Check your connection");
    await versions(reader).getByRole("button", { name: "Retry" }).click();
    await selectFirst(reader);
    await expect(reader.getByText(/Guests can look at versions/)).toBeVisible();
    await expect(reader.getByRole("button", { name: "Restore this version" })).toHaveCount(0);
    await reader.keyboard.press("Escape");
    await reader.route("**/revisions", (route) =>
      route.continue({ headers: { ...route.request().headers(), "sigo-collab-contract": "0" } }),
    );
    await openVersions(reader);
    await expect(versions(reader)).toContainText("Update Sigo to see earlier versions");
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 720, height: 750 });
    await openVersions(page);
    await selectFirst(page);
    await expect(versions(page)).toBeHidden();
    await expect(preview).toBeVisible();
    await page.getByRole("button", { name: "Earlier versions", exact: true }).click();
    await page.context().setOffline(true);
    await expect(versions(page)).toContainText("Earlier versions need a connection");
    await page.context().setOffline(false);
    await expect(versions(page).getByText("Now", { exact: true })).toBeVisible();
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: DELETE_DOCUMENT_MUTATION,
      payload: { id },
    });
    await expect(page.locator('[data-slot="document-deleted-banner"]')).toBeVisible();
    await expect(info(page)).toHaveCount(0);
    await expect(versions(page)).toHaveCount(0);
  } finally {
    await Promise.allSettled(contexts.map((ctx) => ctx.close()));
    await site.dispose();
  }
});
