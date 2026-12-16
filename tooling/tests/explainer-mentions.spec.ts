import { expect, test, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember, seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import {
  CREATE_DOCUMENT_MUTATION,
  GET_DOCUMENT_QUERY,
  SEARCH_DOCUMENTS_QUERY,
  searchDocumentsResultSchema,
  createDocumentId,
  documentLinkReference,
  workspaceDocumentSchema,
} from "../../contexts/documents/src/contract.ts";
import { explainerPublishReceiptSchema } from "../../contexts/explainers/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

async function capture(page: Page, view: string) {
  if (!process.env.SIGO_DESIGN_SHOTS) return;
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
    );
    await recordDesignShot(page, { board: "DeskExplainerWorkspace", state: { view }, theme });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

test("keeps Explainer mentions private until their author shares, then revokes live previews", async ({
  page,
  browser,
}) => {
  test.setTimeout(75_000);
  const site = await startAccountSite({ bindings: { SIGO_EXPLAINERS_ENABLED: "true" } });
  const memberContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
  });
  const memberPage = await memberContext.newPage();
  try {
    const { service, entry } = site;
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const author = await createTestAccount(db, { name: "Leen" });
    const member = await createTestAccount(db, { name: "Mei" });
    const workspaceId = crypto.randomUUID();
    await seedWorkspaces(db, owner, [{ id: workspaceId, name: "Payments", key: "PAY" }]);
    await addWorkspaceMember(db, workspaceId, author);
    await addWorkspaceMember(db, workspaceId, member);
    const authorClient = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId,
      getToken: () => author.sessionToken,
    });
    const memberClient = createWorkspaceHttpClient({
      serviceOrigin: service.origin.origin,
      workspaceId,
      getToken: () => member.sessionToken,
    });
    const docId = createDocumentId();
    const { result } = await authorClient.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_DOCUMENT_MUTATION,
      payload: { id: docId, title: "On-call from a phone" },
    });
    const document = (result as { document: { shortId: string; title: string } }).document;
    await authorClient.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_TASK_MUTATION,
      payload: {
        id: crypto.randomUUID(),
        title: "Answer an agent from the lock screen",
        statusId: "status_in_progress",
      },
    });
    const request = (path: string, body?: object) =>
      service.fetch(`/v1/explainers${path}`, {
        headers: {
          Authorization: `Bearer ${author.sessionToken}`,
          "Content-Type": "application/json",
        },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      });
    const title = "How a terminal reaches your phone";
    const publish = await request("", {
      title,
      html: "<h1>Terminal link</h1>",
      sourceNote: "Based on the protocol documentation.",
    });
    expect(publish.status).toBe(201);
    const { id } = explainerPublishReceiptSchema.parse(await publish.json());

    await signInAs(page, service, author.sessionToken);
    await signInAs(memberPage, service, member.sessionToken);
    const docUrl = new URL(entry);
    docUrl.searchParams.set("workspaces", workspaceId);
    docUrl.searchParams.set("document", documentLinkReference(document));
    await Promise.all([page.goto(docUrl.href), memberPage.goto(docUrl.href)]);
    const authorBody = page.getByRole("textbox", { name: "Document body" });
    const memberBody = memberPage.getByRole("textbox", { name: "Document body" });
    const offer = page.getByRole("dialog", { name: "Share it with Payments?" });
    const chip = '[data-mention-kind="explainer"]';
    await authorBody.click();
    await page.keyboard.type("Before you change anything here, read @terminal");
    const menu = page.getByRole("listbox", { name: "Mention" });
    await expect(
      menu.getByRole("option", { name: /How a terminal reaches your phone/ }),
    ).toBeVisible();
    await capture(page, "mention-picker");
    await page.keyboard.press("Enter");
    await expect(offer).toBeVisible();
    await capture(page, "mention-share");
    await offer.getByRole("button", { name: "Keep private" }).click();
    await expect(authorBody.getByRole("button", { name: title })).toBeVisible();
    await expect(memberBody.locator(chip)).toHaveText("Private Explainer");
    await expect(memberPage.getByRole("dialog", { name: "Share it with Payments?" })).toHaveCount(
      0,
    );
    await capture(memberPage, "mention-private");
    await expect
      .poll(async () => {
        const result = await memberClient.query({ type: GET_DOCUMENT_QUERY, payload: docId });
        return workspaceDocumentSchema.parse(result.result).markdown;
      })
      .toContain(`[Private Explainer](sigo://explainer/${id})`);

    const search = await memberClient.query({
      type: SEARCH_DOCUMENTS_QUERY,
      payload: { query: "terminal reaches", limit: 10 },
    });
    expect(searchDocumentsResultSchema.parse(search.result).hits).toEqual([]);

    const taskUrl = new URL(entry);
    taskUrl.searchParams.set("workspaces", workspaceId);
    taskUrl.searchParams.set("task", "PAY-1");
    await page.goto(taskUrl.href);
    const taskBody = page.getByRole("textbox", { name: "Description" });
    await taskBody.click();
    await page.keyboard.type("@terminal");
    await expect(
      menu.getByRole("option", { name: /How a terminal reaches your phone/ }),
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(offer).toBeVisible();
    await offer.getByRole("button", { name: "Share with Payments" }).click();
    await expect(offer).toBeHidden();
    await expect(taskBody.getByRole("button", { name: title })).toBeVisible();
    await capture(page, "mention-task");

    const readerChip = memberBody.getByRole("button", { name: title });
    await expect(readerChip).toBeVisible();
    await readerChip.hover();
    const preview = memberPage.getByRole("tooltip");
    await expect(preview).toContainText("Leen");
    await expect(preview).toContainText("v1");
    await capture(memberPage, "mention-preview");
    await readerChip.click();
    await expect(memberPage).toHaveURL(/[?&]sharedExplainer=/);
    await memberPage.goto(docUrl.href);
    await expect(readerChip).toBeVisible();
    await readerChip.hover();
    await expect(preview).toBeVisible();
    const revisedTitle = "How a revised terminal reaches your phone";
    const revised = await request("", {
      id,
      title: revisedTitle,
      html: "<h1>Revised terminal link</h1>",
      sourceNote: "Based on the revised protocol documentation.",
    });
    expect(revised.status).toBe(201);
    await expect(memberBody.getByRole("button", { name: revisedTitle })).toBeVisible();
    const unshared = await request(`/${id}/share`, { workspaceId: null });
    expect(unshared.status).toBe(200);
    await expect(preview).toHaveCount(0);
    await expect(memberBody.locator(chip)).toHaveText("Private Explainer");
    await expect(memberBody.getByRole("button", { name: revisedTitle })).toHaveCount(0);

    const sharedAgain = await request(`/${id}/share`, { workspaceId });
    expect(sharedAgain.status).toBe(200);
    const retainedChip = memberBody.getByRole("button", { name: revisedTitle });
    await expect(retainedChip).toBeVisible();
    const left = await service.fetch(`/v1/workspaces/${workspaceId}/leave`, {
      method: "POST",
      headers: { Authorization: `Bearer ${author.sessionToken}` },
    });
    expect(left.status).toBe(200);
    await expect
      .poll(
        async () => {
          if (await retainedChip.isVisible()) await retainedChip.focus();
          return (await preview.allTextContents()).join("");
        },
        { timeout: 15_000 },
      )
      .toContain("Leen, former member");

    await addWorkspaceMember(db, workspaceId, author);
    const newer = await request("", {
      id,
      title: "Separate original after rejoining",
      html: "<h1>A new original version</h1>",
      sourceNote: "Based on the new original protocol documentation.",
    });
    expect(newer.status).toBe(201);
    expect((await request(`/${id}/share`, { workspaceId })).status).toBe(200);
    await retainedChip.click();
    await expect(memberPage).toHaveURL(/[?&]sharedExplainer=/);
    await expect(memberPage.getByText("by Leen, former member")).toBeVisible();
    await expect(
      memberPage.frameLocator('iframe[title="Explainer content"]').getByRole("heading", {
        name: "Revised terminal link",
      }),
    ).toBeVisible();
  } finally {
    await memberContext.close();
    await site.dispose();
  }
});
