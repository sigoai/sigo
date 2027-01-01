import { createRequire } from "node:module";

import { expect, test, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  ADD_OUTCOME_MUTATION,
  MARK_MET_MUTATION,
  UPDATE_PROJECT_MUTATION,
  workspaceProjectSchema,
  workspaceSchema,
} from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

async function overviewShot(page: Page, state: string, width = "wide") {
  await recordDesignShot(page, {
    board: "DeskProjectDetail",
    state: { state, width, platform: "web" },
    theme: "light",
  });
}

test("Project Overview edits a brief on demand and shows Activity and lead completion", async ({
  browser,
  page,
}) => {
  test.setTimeout(90_000);
  const site = await startAccountSite();
  const memberContext = await browser.newContext({
    reducedMotion: "reduce",
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
  });
  try {
    await page.emulateMedia({ colorScheme: "light" });
    const { service } = site;
    const db = await service.d1();
    const owner = await createTestAccount(db, { name: "Mei", email: "mei@example.com" });
    const member = await createTestAccount(db, { name: "Leen", email: "leen@example.com" });
    const headers = {
      Authorization: `Bearer ${owner.sessionToken}`,
      "Content-Type": "application/json",
    };
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Payments", key: "PAY", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const workspace = workspaceSchema.parse(await created.json());
    await addWorkspaceMember(db, workspace.id, member);
    const client = createWorkspaceHttpClient({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => Promise.resolve(owner.sessionToken),
    });
    const mutate = (type: string, payload: unknown) =>
      client.mutate({ mutationId: crypto.randomUUID(), type, payload });

    const listUrl = new URL(site.entry);
    listUrl.searchParams.set("workspaces", workspace.id);
    listUrl.searchParams.set("tab", "projects");
    const openedBriefRooms: string[] = [];
    page.on("websocket", (socket) => {
      if (decodeURIComponent(socket.url()).includes("/rooms/project-brief:")) {
        openedBriefRooms.push(socket.url());
      }
    });
    await page.addInitScript({
      path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
    });
    await signInAs(page, service, owner.sessionToken);
    await page.goto(listUrl.href);
    await expect(page.getByRole("heading", { name: "What are you working toward?" })).toBeVisible();
    await page.context().setOffline(true);
    await expect(page.locator('[data-slot="workspace-offline-status"]')).toContainText("Offline");

    await page.getByRole("button", { name: "New Project", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New Project" });
    await dialog.getByRole("textbox", { name: "Project name" }).fill("Payments v2");
    await dialog
      .getByRole("textbox", { name: "Summary" })
      .fill("Move card checkout to the new ledger and 3DS2");
    await dialog.getByRole("button", { name: /^Write a brief/ }).click();
    const draft = dialog.getByRole("textbox", { name: "Brief", exact: true });
    await expect(draft).toBeFocused();
    await draft.fill("Every card payment settles through the new ledger.");
    await dialog.getByRole("button", { name: "Create Project" }).click();
    const brief = page.getByRole("region", { name: "Project brief" });
    await expect(brief).toContainText("Every card payment settles through the new ledger.");
    expect(openedBriefRooms).toEqual([]);

    await page.context().setOffline(false);
    await expect(page.locator('[data-slot="workspace-offline-status"]')).toHaveCount(0);
    const memberPage = await memberContext.newPage();
    await memberPage.emulateMedia({ colorScheme: "light" });
    await signInAs(memberPage, service, member.sessionToken);
    await memberPage.goto(page.url());
    const memberBrief = memberPage.getByRole("region", { name: "Project brief" });
    await expect(memberBrief).toContainText("Every card payment settles through the new ledger.");
    expect(openedBriefRooms).toEqual([]);

    await brief.getByRole("button", { name: "Edit brief" }).click();
    const editor = brief.getByRole("textbox", { name: "Project brief editor" });
    await expect(editor).toContainText("Every card payment settles through the new ledger.");
    expect(openedBriefRooms).toHaveLength(1);
    await editor.press("End");
    await editor.press("Enter");
    await page.keyboard.insertText("Settlement must be idempotent.");
    await expect(memberBrief).toContainText("Settlement must be idempotent.");

    const ack = await client.pull({ sinceSeq: 0 });
    if (ack.mode !== "snapshot") throw new Error("Expected the Workspace snapshot.");
    const project = workspaceProjectSchema.parse(
      ack.collections.find(({ collection }) => collection === "projects")?.items[0],
    );
    const projectId = project.id;
    expect(project.briefMarkdown).toContain("Settlement must be idempotent.");
    await mutate(CREATE_TASK_MUTATION, {
      id: crypto.randomUUID(),
      title: "Fallback",
      statusId: "status_canceled",
      projectId,
    });
    await expect(page.getByText("All outcomes are met.", { exact: true })).toHaveCount(0);
    await mutate(CREATE_TASK_MUTATION, {
      id: crypto.randomUUID(),
      title: "New ledger",
      statusId: "status_accepted",
      projectId,
    });

    const activity = page.getByRole("complementary", { name: "Activity" });
    await expect(activity.getByRole("listitem").first()).toContainText("Mei completed PAY-2");
    const outcome = { id: crypto.randomUUID(), projectId };
    await mutate(ADD_OUTCOME_MUTATION, { ...outcome, sentence: "The ledger can settle a payment" });
    await mutate(MARK_MET_MUTATION, outcome);
    const complete = page.getByRole("button", { name: "Complete project", exact: true });
    await expect(complete).toBeVisible();
    const projectViolations = await page
      .locator('[data-slot="project-detail"]')
      .evaluate(async (element) => {
        const axe = Reflect.get(window, "axe") as typeof import("axe-core");
        const { violations } = await axe.run(element, { runOnly: ["wcag2a", "wcag2aa"] });
        return violations.map(({ id }) => id);
      });
    expect(projectViolations).toEqual([]);
    await expect(memberPage.getByText("All outcomes are met.", { exact: true })).toBeVisible();
    await expect(
      memberPage.getByRole("button", { name: "Complete project", exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole("tablist", { name: "Project tabs" })
      .getByRole("tab", { name: /^Tasks/ })
      .click();
    await expect(complete).toBeVisible();
    await page.getByRole("tab", { name: "Overview", exact: true }).click();
    await overviewShot(page, "all-done");
    await overviewShot(memberPage, "all-done-member");
    await page.setViewportSize({ width: 1100, height: 900 });
    await memberPage.setViewportSize({ width: 1100, height: 900 });
    await overviewShot(page, "all-done", "narrow");
    await overviewShot(memberPage, "all-done-member", "narrow");
    await page.setViewportSize({ width: 1440, height: 900 });
    await memberPage.setViewportSize({ width: 1440, height: 900 });
    await complete.click();
    await expect(page.getByText("All outcomes are met.", { exact: true })).toHaveCount(0);
    await expect(activity.getByRole("listitem").first()).toContainText("Mei moved to Completed");

    await mutate(UPDATE_PROJECT_MUTATION, { id: projectId, leadAccountId: member.accountId });
    await expect(activity.getByRole("listitem").first()).toContainText("Mei set the lead to Leen");
    const demoted = await service.fetch(
      `/v1/workspaces/${workspace.id}/members/${member.accountId}/role`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({ role: "guest" }),
      },
    );
    expect(demoted.status).toBe(200);
    await expect(activity.getByRole("listitem").first()).toContainText(
      "Lead cleared: Leen left the Workspace",
    );
    await expect(memberBrief.getByRole("button", { name: "Edit brief" })).toHaveCount(0);
    await expect(memberBrief).toContainText("Settlement must be idempotent.");
  } finally {
    await memberContext.close();
    await site.dispose();
  }
});
