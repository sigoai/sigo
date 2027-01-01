import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import {
  expect,
  test,
  type Browser,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import {
  ADD_OUTCOME_MUTATION,
  MARK_MET_MUTATION,
  workspaceProjectSchema,
} from "../../contexts/workspaces/src/contract.ts";
import {
  createProject,
  projectMod,
  projectNameField,
  projectRow,
  projectTab,
  startProjectAcceptance,
  type ProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

const initialName = "Payments v2";
const renamed = "Payments refresh";
const initialBrief = "Every card payment settles through the new ledger.";
const taskTitle = "Route card payments through LedgerClient";
const documentTitle = "Ledger posting rules";
const offlineStatus = '[data-slot="workspace-offline-status"]';
const projectDetails = '[data-slot="project-detail"]';
const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);

async function scanProject(target: Locator, label: string, info: TestInfo) {
  await expect(target).toBeVisible();
  const page = target.page();
  await page.evaluate(axeSource);
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator("html")).toHaveClass(
      theme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
    );
    const violations = await target.evaluate(async (element) => {
      const axe = Reflect.get(window, "axe") as typeof import("axe-core");
      const report = await axe.run(element, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] },
      });
      return report.violations.map(({ id, impact, nodes }) => ({
        id,
        impact,
        nodes: nodes.map(({ target, failureSummary }) => ({ target, failureSummary })),
      }));
    });
    await info.attach(`axe-${label}-${theme}`, {
      body: JSON.stringify(violations, null, 2),
      contentType: "application/json",
    });
    expect.soft(violations, `${label} ${theme}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).not.toHaveClass(/(?:^| )dark(?: |$)/);
}

function detailShots(page: Page, platform: ProjectPlatform, state: string) {
  return captureProjectDesign(page, platform, "DeskProjectDetail", { state }, ["wide", "narrow"]);
}

async function renameProject(page: Page, from: string, to: string) {
  await page.getByRole("button", { name: `Edit Project name: ${from}`, exact: true }).click();
  const field = projectNameField(page);
  await field.fill(to);
  await field.press("Enter");
  await expect(page.getByRole("heading", { name: to, exact: true })).toBeVisible();
}

async function readProjects(fixture: ProjectAcceptance) {
  const snapshot = await fixture.client.pull({ sinceSeq: 0 });
  if (snapshot.mode !== "snapshot") throw new Error("Expected a Workspace snapshot.");
  return (
    snapshot.collections.find(({ collection }) => collection === "projects")?.items ?? []
  ).map((item) => workspaceProjectSchema.parse(item));
}

async function editBrief(page: Page) {
  const region = page.getByRole("region", { name: "Project brief" });
  await region.getByRole("button", { name: "Edit brief" }).click();
  const editor = region.getByRole("textbox", { name: "Project brief editor" });
  await expect(editor).toContainText(initialBrief, { timeout: 15_000 });
  return editor;
}

async function appendBrief(editor: Locator, text: string) {
  await editor.press(projectMod === "Meta" ? "Meta+ArrowDown" : "Control+End");
  await editor.press("Enter");
  await editor.page().keyboard.insertText(text);
  await expect(editor).toContainText(text);
}

async function verifyBrief(member: Page, owner: Page, fixture: ProjectAcceptance) {
  const memberEditor = await editBrief(member);
  const ownerEditor = await editBrief(owner);
  await appendBrief(memberEditor, "Mei live caret marker.");
  await expect(ownerEditor).toContainText("Mei live caret marker.");
  await expect(owner.getByRole("img", { name: "Mei is editing here" })).toBeVisible();
  await appendBrief(ownerEditor, "Leen live caret marker.");
  await expect(memberEditor).toContainText("Leen live caret marker.");
  await expect(member.getByRole("img", { name: "Leen is editing here" })).toBeVisible();

  await owner.context().setOffline(true);
  await expect(owner.locator(offlineStatus)).toContainText("Offline");
  await appendBrief(ownerEditor, "OfflineLeenBranch");
  await appendBrief(memberEditor, "OnlineMeiBranch");
  await expect(memberEditor).not.toContainText("OfflineLeenBranch");
  await expect(ownerEditor).not.toContainText("OnlineMeiBranch");
  await owner.context().setOffline(false);

  for (const editor of [ownerEditor, memberEditor]) {
    await expect(editor).toContainText("OfflineLeenBranch", { timeout: 15_000 });
    await expect(editor).toContainText("OnlineMeiBranch", { timeout: 15_000 });
    await expect(editor.page().getByRole("dialog")).toHaveCount(0);
  }
  await expect
    .poll(
      async () => (await readProjects(fixture)).find(({ name }) => name === renamed)?.briefMarkdown,
    )
    .toMatch(/OfflineLeenBranch[\s\S]*OnlineMeiBranch|OnlineMeiBranch[\s\S]*OfflineLeenBranch/);
}

async function verifyOfflineQueue(owner: Page, member: Page, fixture: ProjectAcceptance) {
  for (const page of [owner, member]) {
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await expect(projectRow(page, renamed)).toBeVisible();
  }
  await owner.context().setOffline(true);
  await expect(owner.locator(offlineStatus)).toContainText("Offline");
  await createProject(owner, "Offline draft");
  await renameProject(owner, "Offline draft", "Offline confirmed");
  await expect(owner.locator(offlineStatus)).toContainText("2 changes pending");
  await expect(projectRow(member, "Offline confirmed")).toHaveCount(0);
  await expect(projectRow(member, "Offline draft")).toHaveCount(0);

  await owner.context().setOffline(false);
  await expect(owner.locator(offlineStatus)).toHaveCount(0);
  await owner.getByRole("link", { name: "Projects", exact: true }).click();
  for (const page of [owner, member]) {
    await expect(projectRow(page, "Offline confirmed")).toHaveCount(1);
    await expect(projectRow(page, "Offline draft")).toHaveCount(0);
    await expect(page.locator('[data-slot="project-row"]')).toHaveCount(2);
  }
  await expect
    .poll(async () => (await readProjects(fixture)).map(({ name }) => name).sort())
    .toEqual(["Offline confirmed", renamed]);
}

async function changeTaskStatus(page: Page, from: string, to: string) {
  await page.getByRole("link", { name: new RegExp(taskTitle) }).click();
  await page.getByRole("button", { name: `Status: ${from}`, exact: true }).click();
  await page.getByRole("option", { name: to, exact: true }).click();
  await expect(page.getByRole("button", { name: `Status: ${to}`, exact: true })).toBeVisible();
  await page
    .getByRole("navigation", { name: "Breadcrumb" })
    .getByRole("button", { name: renamed, exact: true })
    .click();
}

function activity(page: Page) {
  return page.getByRole("complementary", { name: "Activity" });
}

async function verifyCompletion(
  member: Page,
  owner: Page,
  fixture: ProjectAcceptance,
  platform: ProjectPlatform,
  info: TestInfo,
) {
  for (const page of [member, owner]) await projectRow(page, renamed).getByRole("link").click();
  const status = (label: string) =>
    member
      .getByRole("group", { name: "Project properties" })
      .getByRole("button", { name: `Status: ${label}`, exact: true });
  await expect(status("Planned")).toBeVisible();
  await projectTab(member, /^Tasks /).click();
  await member.getByRole("button", { name: "New Task", exact: true }).click();
  const task = member.getByRole("dialog", { name: "New Task" });
  await expect(
    task.getByRole("button", { name: `Project: ${renamed}`, exact: true }),
  ).toBeVisible();
  await task.getByRole("textbox", { name: "Title", exact: true }).fill(taskTitle);
  await task.getByRole("button", { name: /^Create Task/ }).click();
  await expect(member.getByRole("link", { name: new RegExp(taskTitle) })).toBeVisible();
  await member.context().setOffline(true);
  await expect(member.locator(offlineStatus)).toContainText("Offline");
  await changeTaskStatus(member, "Todo", "In progress");
  await expect(status("In progress")).toBeVisible();
  await expect(owner.getByRole("button", { name: "Status: Planned" })).toBeVisible();
  await member.context().setOffline(false);
  await projectTab(member, "Overview").click();
  await expect(activity(member)).toContainText("Sigo moved to In progress");
  await expect(activity(owner)).toContainText("Sigo moved to In progress");

  await projectTab(member, /^Tasks /).click();
  await expect(member.locator('[data-slot="task-toast"]')).toHaveCount(0, { timeout: 9_000 });
  await scanProject(member.locator(projectDetails), "tasks", info);
  await changeTaskStatus(member, "In progress", "Done");
  const project = (await readProjects(fixture)).find(({ name }) => name === renamed);
  if (!project) throw new Error("Expected the Project.");
  const outcome = { id: crypto.randomUUID(), projectId: project.id };
  await fixture.client.mutate({
    type: ADD_OUTCOME_MUTATION,
    mutationId: crypto.randomUUID(),
    payload: { ...outcome, sentence: "The ledger handles card payments" },
  });
  await fixture.client.mutate({
    type: MARK_MET_MUTATION,
    mutationId: crypto.randomUUID(),
    payload: outcome,
  });
  const banner = (page: Page) => page.getByText("All outcomes are met.", { exact: true });
  const complete = (page: Page) =>
    page.getByRole("button", { name: "Complete project", exact: true });
  await expect(complete(member)).toBeVisible();
  await expect(status("In progress")).toBeVisible();
  await expect(banner(owner)).toBeVisible();
  await expect(complete(owner)).toBeVisible();
  await member.context().setOffline(true);
  await expect(member.locator(offlineStatus)).toContainText("Offline");
  await projectTab(member, "Overview").click();
  await expect(activity(member)).toContainText("Mei completed PAY-1");
  await member.context().setOffline(false);
  await expect(member.locator(offlineStatus)).toHaveCount(0);
  await detailShots(member, platform, "all-done");
  await detailShots(owner, platform, "all-done-member");
  await complete(member).click();
  await expect(status("Completed")).toBeVisible();
  await expect(banner(owner)).toHaveCount(0);
  await expect(activity(owner)).toContainText("Mei moved to Completed");
}

async function verifyDeletion(
  member: Page,
  owner: Page,
  fixture: ProjectAcceptance,
  platform: ProjectPlatform,
  info: TestInfo,
) {
  await projectTab(member, /^Documents /).click();
  await member.getByRole("button", { name: "New Document", exact: true }).click();
  const dialog = member.getByRole("dialog", { name: "New Document" });
  await dialog.getByRole("textbox", { name: "Document title" }).fill(documentTitle);
  await dialog.getByRole("button", { name: "Create Document" }).click();

  await expect(member.getByRole("link", { name: new RegExp(documentTitle) })).toBeVisible();
  await scanProject(member.locator(projectDetails), "documents", info);

  const exactLink = member.url();
  await member.getByRole("button", { name: "Project actions" }).click();
  await member.getByRole("menuitem", { name: "Delete Project..." }).click();
  const confirmation = member.getByRole("alertdialog", { name: `Delete ${renamed}?` });
  await expect(confirmation.getByText(/^This Project has 1 Task\./)).toBeVisible();
  await confirmation.getByRole("button", { name: "Delete Project", exact: true }).click();
  const deleted = (page: Page) => page.getByRole("region", { name: "Deleted Project" });
  const restore = (page: Page) =>
    deleted(page).getByRole("button", { name: "Restore", exact: true });
  for (const page of [member, owner]) {
    await expect(
      deleted(page).getByRole("heading", { name: `${renamed} was deleted` }),
    ).toBeVisible();
    await expect(deleted(page).getByText(/^Deleted by Mei on/)).toBeVisible();
    await expect(deleted(page).locator("time")).toHaveAttribute("datetime", /T/);
    await expect(restore(page)).toBeVisible();
  }
  await scanProject(deleted(member), "deleted", info);
  await detailShots(member, platform, "deleted");
  await deleted(member).getByRole("link", { name: "Back to Projects" }).click();
  await expect(projectRow(member, "Offline confirmed")).toBeVisible();
  await expect(projectRow(member, renamed)).toHaveCount(0);
  await fixture.demoteMember();
  await member.goto(exactLink);
  await expect(deleted(member)).toBeVisible();
  await expect(restore(member)).toHaveCount(0);

  await restore(owner).click();
  await expect(activity(owner).getByRole("listitem").first()).toContainText(
    "Leen restored the Project",
  );
  await expect(activity(owner)).toContainText("Mei deleted the Project");
  await expect(member.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
  await expect(
    member.getByRole("group", { name: "Project properties" }).getByRole("button"),
  ).toHaveCount(0);
  await member.getByRole("button", { name: "Project actions" }).click();
  await expect(member.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
  await expect(member.getByRole("menuitem", { name: "Delete Project..." })).toHaveCount(0);
  await member.keyboard.press("Escape");
  await expect(member.getByRole("button", { name: "Edit brief" })).toHaveCount(0);
  await expect(member.getByRole("region", { name: "Project brief" })).toContainText(
    "OfflineLeenBranch",
  );
  await scanProject(member.locator(projectDetails), "guest", info);
  await detailShots(member, platform, "guest");
  await projectTab(member, "Tasks 1").click();
  await member.getByRole("button", { name: "Done 1", exact: true }).click();
  await expect(member.getByRole("link", { name: new RegExp(taskTitle) })).toBeVisible();
  await expect(member.getByRole("button", { name: "New Task", exact: true })).toHaveCount(0);
  await projectTab(member, "Documents 1").click();
  await expect(member.getByRole("link", { name: new RegExp(documentTitle) })).toBeVisible();
  await expect(member.getByRole("button", { name: "New Document", exact: true })).toHaveCount(0);
  await member.getByRole("link", { name: "Projects", exact: true }).click();
  await expect(member.getByRole("button", { name: "New Project", exact: true })).toHaveCount(0);
}

async function verifyProjectAcceptance(
  browser: Browser,
  platform: ProjectPlatform,
  info: TestInfo,
) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    await info.attach("environment", {
      body: JSON.stringify(fixture.environment, null, 2),
      contentType: "application/json",
    });
    const member = await fixture.openMember();
    const owner = await fixture.openOwner();
    await expect(
      owner.getByRole("heading", { name: "What are you working toward?" }),
    ).toBeVisible();
    await member.getByRole("button", { name: "New Project", exact: true }).click();
    const dialog = member.getByRole("dialog", { name: "New Project" });
    await scanProject(dialog, "new-project", info);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await createProject(member, initialName, initialBrief);
    const oldReference = new URL(member.url()).searchParams.get("project");
    expect(oldReference).toMatch(/^payments-v2-[a-f0-9]{12}$/);
    await expect(projectRow(owner, initialName)).toBeVisible();
    await projectRow(owner, initialName).getByRole("link").click();
    await expect(owner.getByRole("heading", { name: initialName, exact: true })).toBeVisible();

    await scanProject(member.locator(projectDetails), "overview", info);
    await detailShots(member, platform, "overview");
    const beforeRename = await owner.evaluate(() => performance.timeOrigin);
    await renameProject(member, initialName, renamed);
    await expect(owner.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    expect(await owner.evaluate(() => performance.timeOrigin)).toBe(beforeRename);
    const canonical = `payments-refresh-${oldReference?.slice(-12)}`;
    await owner.goto(fixture.workspaceUrl(owner.url(), oldReference!));
    await expect(owner).toHaveURL((url) => url.searchParams.get("project") === canonical);
    await expect(owner.getByRole("heading", { name: renamed, exact: true })).toBeVisible();

    await verifyBrief(member, owner, fixture);
    await verifyOfflineQueue(owner, member, fixture);
    await scanProject(member.getByRole("region", { name: "Payments Projects" }), "list", info);
    await verifyCompletion(member, owner, fixture, platform, info);
    await verifyDeletion(member, owner, fixture, platform, info);
  } finally {
    await fixture.dispose();
  }
}

test("Integrated Project lifecycle, two editors, offline sync and Guest permissions", async ({
  browser,
}, info) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated hc core (SIGO_TEST_HC).");
  test.setTimeout(120_000);
  await verifyProjectAcceptance(browser, "web", info);
});

async function openVersions(page: Page) {
  await page.getByRole("button", { name: "Project actions" }).click();
  await page.getByRole("menuitem", { name: "Earlier versions" }).click();
  return page.getByRole("complementary", { name: "Earlier versions" });
}

test("Project brief versions", async ({ browser }) => {
  test.setTimeout(90_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const owner = await fixture.openOwner();
    await createProject(owner, initialName);
    await owner.getByRole("button", { name: "Project actions" }).click();
    await captureProjectDesign(owner, "web", "DeskProjectDetail", { state: "menu", width: "wide" });
    await owner.getByRole("menuitem", { name: "Earlier versions" }).click();
    const panel = owner.getByRole("complementary", { name: "Earlier versions" });
    await expect(panel).toContainText("What was here before appears after a change.");
    const editor = owner.getByRole("textbox", { name: "Project brief editor" });
    await editor.fill(initialBrief, { timeout: 5000 });
    const guest = await fixture.openGuest();
    await projectRow(guest, initialName).getByRole("link").click();
    await guest.route("**/revisions", (route) => route.abort(), { times: 1 });
    const watcher = await openVersions(guest);
    await expect(watcher).toContainText("Earlier versions did not load");
    await watcher.getByRole("button", { name: "Retry" }).click();
    await expect(watcher).toContainText("Now");
    const now = panel.getByRole("listitem").first();
    await now.hover();
    await now.getByRole("button", { name: "Name this version" }).click();
    const field = panel.getByRole("textbox", { name: "Name of this version" });
    await field.fill("First draft");
    await field.press("Enter");
    await expect(watcher).toContainText("First draft");
    await expect(watcher.getByRole("button", { name: "Name this version" })).toHaveCount(0);
    await captureProjectDesign(owner, "web", "DeskProjectDetail", {
      state: "history-open",
      width: "wide",
    });
    await appendBrief(editor, "Ready for approval");
    const current = async () => (await readProjects(fixture))[0]!;
    await expect.poll(async () => (await current()).briefMarkdown).toContain("Ready for approval");
    await renameProject(owner, initialName, renamed);
    await expect.poll(async () => (await current()).name).toBe(renamed);
    const before = await current();
    const member = await fixture.openMember();
    await expect(projectRow(member, renamed)).toBeVisible();
    await member.keyboard.press(projectMod === "Meta" ? "Meta+k" : "Control+Shift+K");
    await member
      .getByRole("dialog", { name: "Command palette" })
      .getByRole("combobox")
      .fill("Ready for approval");
    const match = member.getByRole("option", { name: renamed });
    await expect(match).toBeVisible();
    await watcher.getByRole("button", { name: /^First draft/ }).click();
    await expect(guest.getByRole("document", { name: "Version preview" })).toContainText(
      initialBrief,
    );
    await expect(guest.getByRole("button", { name: "Restore this version" })).toHaveCount(0);
    await guest.getByRole("button", { name: "Back to now" }).click();
    await panel.getByRole("button", { name: /^First draft/ }).click();
    const preview = owner.getByRole("document", { name: "Version preview" });
    await expect(preview).toContainText(initialBrief);
    await expect(preview).not.toContainText("Ready for approval");
    await captureProjectDesign(owner, "web", "DeskProjectDetail", {
      state: "history",
      width: "wide",
    });
    await owner.getByRole("button", { name: "Restore this version" }).click();
    await expect(editor).toHaveText(initialBrief);
    await expect(match).toHaveCount(0);
    await expect(guest.getByRole("region", { name: "Project brief" })).not.toContainText(
      "Ready for approval",
    );
    await expect
      .poll(current)
      .toEqual({ ...before, briefMarkdown: initialBrief, updatedAt: expect.any(Number) });
    await expect(
      owner.getByRole("status").filter({ hasText: "Restored the version" }),
    ).toBeVisible();
    await owner.getByText("Undo", { exact: true }).click();
    await expect(editor).toContainText("Ready for approval");
    await expect(match).toBeVisible();
    await expect.poll(current).toEqual({ ...before, updatedAt: expect.any(Number) });
    await expect(guest.getByRole("region", { name: "Project brief" })).toContainText(
      "Ready for approval",
    );
    await owner.keyboard.press("Escape");
    await owner.setViewportSize({ width: 720, height: 900 });
    await openVersions(owner);
    await expect(panel).toBeVisible();
    await captureProjectDesign(owner, "web", "DeskProjectDetail", {
      state: "history-open",
      width: "small",
    });
    await panel.getByRole("button", { name: /^First draft/ }).click();
    await expect(panel).toBeHidden();
    await expect(preview).toContainText(initialBrief);
    await captureProjectDesign(owner, "web", "DeskProjectDetail", {
      state: "history",
      width: "small",
    });
    await owner.getByRole("button", { name: "Earlier versions", exact: true }).click();
    await owner.context().setOffline(true);
    await expect(panel).toContainText("Earlier versions need a connection");
    await owner.context().setOffline(false);
    await expect(panel).toContainText("First draft");
    await guest.keyboard.press("Escape");
    await guest.route("**/revisions", (route) =>
      route.continue({ headers: { ...route.request().headers(), "sigo-collab-contract": "0" } }),
    );
    await openVersions(guest);
    await expect(watcher).toContainText("Update Sigo to see earlier versions");
  } finally {
    await fixture.dispose();
  }
});
