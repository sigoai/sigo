import { createRequire } from "node:module";

import { expect, test, type Page } from "@playwright/test";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { addWorkspaceMember } from "../../apps/server/test/workspaces.ts";
import { CREATE_DOCUMENT_MUTATION } from "../../contexts/documents/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  ADD_OUTCOME_MUTATION,
  CREATE_PROJECT_MUTATION,
  MARK_MET_MUTATION,
  UPDATE_PROJECT_MUTATION,
  projectLinkReference,
  projectMutationResultSchema,
  workspaceSchema,
} from "../../contexts/workspaces/src/contract.ts";
import { signInAs, startAccountSite } from "./account-fixture.ts";
import { createProject } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

const mod = process.platform === "darwin" ? "Meta" : "Control";
const OPEN_PALETTE = process.platform === "darwin" ? "Meta+k" : "Control+Shift+K";
test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: process.env.SIGO_DESIGN_SHOTS ? 2 : 1,
});

async function deleteProject(page: Page) {
  await page.getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Undo/ })).toBeVisible();
}

test("Deleted Project link, restore permissions, Undo, and associated content", async ({
  browser,
  page,
}) => {
  test.setTimeout(90_000);
  const site = await startAccountSite();
  const otherContext = await browser.newContext({ reducedMotion: "reduce" });
  try {
    const { service } = site;
    const db = await service.d1();
    const owner = await createTestAccount(db, { name: "Leen" });
    const member = await createTestAccount(db, { name: "Mei" });
    const guest = await createTestAccount(db, { name: "Sam" });
    const created = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    expect(created.status).toBe(201);
    const workspace = workspaceSchema.parse(await created.json());
    await addWorkspaceMember(db, workspace.id, member);
    await addWorkspaceMember(db, workspace.id, guest, { role: "guest" });
    const client = createWorkspaceHttpClient({
      workspaceId: workspace.id,
      serviceOrigin: service.origin.origin,
      getToken: () => Promise.resolve(owner.sessionToken),
    });
    const mutate = (type: string, payload: unknown) =>
      client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    const projectId = crypto.randomUUID();
    const project = projectMutationResultSchema.parse(
      (await mutate(CREATE_PROJECT_MUTATION, { id: projectId, name: "Payments v2" })).result,
    ).project;
    await mutate(CREATE_TASK_MUTATION, {
      id: crypto.randomUUID(),
      title: "Settle card payments",
      projectId,
    });
    await mutate(CREATE_DOCUMENT_MUTATION, {
      id: crypto.randomUUID(),
      title: "Settlement notes",
      projectId,
    });

    const listUrl = new URL(site.entry);
    listUrl.searchParams.set("workspaces", workspace.id);
    listUrl.searchParams.set("tab", "projects");
    const projectUrl = new URL(listUrl);
    projectUrl.searchParams.set("project", projectLinkReference(project));
    const memberPage = await otherContext.newPage();
    const guestContext = await browser.newContext({ reducedMotion: "reduce" });
    try {
      const guestPage = await guestContext.newPage();
      await page.addInitScript({
        path: createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
      });
      for (const [target, token] of [
        [page, owner.sessionToken],
        [memberPage, member.sessionToken],
        [guestPage, guest.sessionToken],
      ] as const) {
        await signInAs(target, service, token);
        await target.goto(projectUrl.href);
        await expect(
          target.getByRole("heading", { name: "Payments v2", exact: true }),
        ).toBeVisible();
      }
      const outcome = { projectId, id: crypto.randomUUID() };
      await mutate(ADD_OUTCOME_MUTATION, { ...outcome, sentence: "Every payment settles" });
      await mutate(MARK_MET_MUTATION, outcome);
      await expect(memberPage.getByText("Everything is met", { exact: true })).toBeVisible();
      await expect(memberPage.getByRole("button", { name: "Finish Project" })).toHaveCount(0);
      await memberPage.getByRole("button", { name: "Project actions" }).click();
      await expect(memberPage.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
      await expect(memberPage.getByRole("menuitem", { name: "Activity" })).toBeVisible();
      await expect(
        memberPage.getByRole("menuitem", { name: /Pause Project|Cancel Project|Delete/ }),
      ).toHaveCount(0);
      await captureProjectDesign(memberPage, "web", "DeskProjectHome", {
        state: "memberMenu",
        pinned: "false",
        text: "100",
        width: "wide",
      });
      await memberPage.keyboard.press("Escape");
      await mutate(UPDATE_PROJECT_MUTATION, { id: projectId, status: "completed" });
      await expect(memberPage.getByRole("heading", { name: "Project finished" })).toBeVisible();
      await expect(memberPage.getByRole("button", { name: "Reopen" })).toHaveCount(0);
      await mutate(UPDATE_PROJECT_MUTATION, { id: projectId, status: "in_progress" });
      await expect(memberPage.getByText("Everything is met", { exact: true })).toBeVisible();
      await memberPage.getByRole("button", { name: "Project actions" }).click();
      await memberPage.getByRole("menuitem", { name: "Change name and icon…" }).click();
      await expect(memberPage.getByRole("textbox", { name: "Project name" })).toBeFocused();
      await memberPage.keyboard.press("Escape");
      await expect(
        memberPage.getByRole("button", { name: "Project icon and color" }),
      ).toBeVisible();
      await mutate(UPDATE_PROJECT_MUTATION, { id: projectId, leadAccountId: member.accountId });
      await expect(memberPage.getByRole("button", { name: "Lead: Mei" })).toBeVisible();
      await expect(memberPage.getByRole("button", { name: "Finish Project" })).toBeVisible();
      await page.getByRole("button", { name: "Project actions" }).click();
      await page.getByRole("menuitem", { name: "Pause Project" }).click();
      await expect(memberPage.getByRole("button", { name: "Continue" })).toBeVisible();
      await expect(guestPage.getByRole("heading", { name: "Project paused" })).toBeVisible();
      await expect(guestPage.getByRole("button", { name: "Continue" })).toHaveCount(0);
      await memberPage.getByRole("button", { name: "Continue" }).click();
      await expect(page.getByRole("button", { name: "Finish Project" })).toBeVisible();
      await guestPage.getByRole("button", { name: "Project actions" }).click();
      await expect(guestPage.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
      await expect(guestPage.getByRole("menuitem", { name: "Delete", exact: true })).toHaveCount(0);
      await guestPage.keyboard.press("Escape");

      const taskPage = await page.context().newPage();
      await signInAs(taskPage, service, owner.sessionToken);
      const tasksUrl = new URL(listUrl);
      tasksUrl.searchParams.delete("tab");
      await taskPage.goto(tasksUrl.href);
      const filters = taskPage.locator('[data-slot="task-list-toolbar"]');
      await filters.getByRole("button", { name: "Display" }).click();
      await taskPage.getByRole("menuitemradio", { name: "Project", exact: true }).click();
      const taskRow = taskPage.locator('[data-slot="task-row"]');
      const taskProjectLabel = taskRow.getByRole("button", { name: "Payments v2", exact: true });
      await expect(taskProjectLabel).toBeVisible();

      await deleteProject(memberPage);
      const deleted = page.getByRole("region", { name: "Deleted Project" });
      await expect(deleted.getByRole("heading", { name: "Payments v2 was deleted" })).toBeVisible();
      await expect(deleted.getByText(/^Deleted by Mei on/)).toBeVisible();
      await expect(deleted.locator("time")).toHaveAttribute("datetime", /T/);
      await expect(
        guestPage.getByRole("heading", { name: "Payments v2 was deleted" }),
      ).toBeVisible();
      await expect(guestPage.getByRole("button", { name: "Restore", exact: true })).toHaveCount(0);
      await expect(taskPage.getByRole("heading", { name: /\bNo Project \d+$/ })).toBeVisible();
      await expect(taskProjectLabel).toHaveCount(0);
      await expect(filters.getByRole("button", { name: "Project", exact: true })).toHaveCount(0);
      await taskPage.getByRole("link", { name: /Settle card payments/ }).click();
      const breadcrumb = taskPage.getByRole("navigation", { name: "Breadcrumb" });
      await expect(breadcrumb).not.toContainText("Payments v2");
      const projectField = taskPage.getByRole("button", {
        name: "Project: Add to project",
      });
      await expect(projectField).toBeVisible();
      await projectField.click();
      await expect(taskPage.getByRole("menuitemradio", { name: "Payments v2" })).toHaveCount(0);
      await taskPage.keyboard.press("Escape");
      const violations = await deleted.evaluate(async (region) => {
        const axe = Reflect.get(window, "axe") as typeof import("axe-core");
        const { violations } = await axe.run(region, { runOnly: ["wcag2a", "wcag2aa"] });
        return violations.map(({ id }) => id);
      });
      expect(violations).toEqual([]);

      await memberPage.getByRole("button", { name: /^Undo/ }).click();
      await expect(page.getByRole("heading", { name: "Payments v2", exact: true })).toBeVisible();
      await expect(breadcrumb).toContainText("Payments v2");
      await expect(taskPage.getByRole("button", { name: "Project: Payments v2" })).toBeVisible();
      await taskPage.close();

      await deleteProject(page);
      const restore = memberPage.getByRole("button", { name: "Restore", exact: true });
      await restore.click();
      await expect(page.getByRole("heading", { name: "Payments v2", exact: true })).toBeVisible();
      await deleteProject(memberPage);
      await expect(deleted).toBeVisible();
      const panel = page.getByRole("region", { name: "Payments Projects" });
      const bounds = await panel.boundingBox();
      expect(bounds?.height).toBeGreaterThan(800);
      await captureProjectDesign(page, "web", "DeskProjectHome", {
        state: "deleted",
        width: "wide",
        text: "100",
        pinned: "false",
      });
      await deleted.getByRole("link", { name: "Back to Projects" }).click();
      await expect(
        page.getByRole("heading", { name: "What are you working toward?" }),
      ).toBeVisible();
      await page.keyboard.press(OPEN_PALETTE);
      const palette = page.getByRole("dialog", { name: "Command palette" });
      await palette.getByRole("combobox").fill("Payments v2");
      await expect(palette.getByRole("option", { name: /^Payments v2(?:\s|$)/ })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await page.goto(projectUrl.href);
      await deleted.getByRole("button", { name: "Restore", exact: true }).click();
      await page.getByRole("button", { name: "Project actions" }).click();
      await page.getByRole("menuitem", { name: "Activity" }).click();
      const restored = page
        .getByRole("complementary", { name: "Activity" })
        .getByRole("listitem")
        .filter({ hasText: "Restored the Project" })
        .first();
      await expect(restored).toContainText("Leen");
      await page.keyboard.press(`${mod}+z`);
      await expect(deleted).toBeVisible();
      await deleted.getByRole("button", { name: "Restore", exact: true }).click();

      await expect(page.getByText("Settle card payments", { exact: true })).toBeVisible();

      const about = page.getByRole("button", { name: "About", exact: true });
      if ((await about.getAttribute("aria-expanded")) === "false") await about.click();
      await expect(page.getByRole("link", { name: "Settlement notes" })).toBeVisible();

      await page.getByRole("link", { name: "All Projects", exact: true }).click();
      await createProject(page, "Undo this Project");
      await page.getByRole("button", { name: /^Undo/ }).click();
      await expect(
        page.getByRole("heading", { name: "Undo this Project was deleted" }),
      ).toBeVisible();
      await page.getByRole("link", { name: "Back to Projects" }).click();
      await expect(page.locator('[data-slot="project-row"]')).toHaveCount(1);
    } finally {
      await guestContext.close();
    }
  } finally {
    await otherContext.close();
    await site.dispose();
  }
});
