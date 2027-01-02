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
  ADD_DECISION_MUTATION,
  ADD_EVIDENCE_MUTATION,
  ADD_OUTCOME_MUTATION,
  MARK_MET_MUTATION,
  workspaceProjectSchema,
} from "../../contexts/workspaces/src/contract.ts";
import {
  createProject,
  projectNameField,
  projectRow,
  openProjectActivity,
  startProjectAcceptance,
  type ProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

const initialName = "Payments v2";
const renamed = "Payments refresh";
const goal = "Every card payment settles through the new ledger.";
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

async function editGoal(page: Page, value: string) {
  await page.getByRole("button", { name: /^Edit Goal/ }).click();
  const editor = page.getByRole("textbox", { name: "Goal" });
  await editor.fill(value);
  await editor.press("Enter");
}

async function verifyGoal(member: Page, owner: Page, fixture: ProjectAcceptance) {
  await editGoal(member, goal);
  await expect(owner.getByText(goal, { exact: true })).toBeVisible();
  await owner.context().setOffline(true);
  await expect(owner.locator(offlineStatus)).toContainText("Offline");
  await editGoal(owner, "The ledger settles every payment. Each shop can download a receipt.");
  await expect(member.getByText(goal, { exact: true })).toBeVisible();
  await owner.context().setOffline(false);
  await expect(member.getByText("Each shop can download a receipt.")).toBeVisible();
  await expect
    .poll(async () => (await readProjects(fixture)).find(({ name }) => name === renamed)?.summary)
    .toContain("Each shop can download a receipt.");
}

async function verifyOfflineQueue(owner: Page, member: Page, fixture: ProjectAcceptance) {
  for (const page of [owner, member]) {
    await page.getByRole("link", { name: "All Projects", exact: true }).click();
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
  await owner.getByRole("link", { name: "All Projects", exact: true }).click();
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
  await page.getByRole("button", { name: taskTitle, exact: true }).click();
  await page
    .getByRole("complementary", { name: "Task", exact: true })
    .getByRole("button", { name: `Status: ${from}`, exact: true })
    .click();
  await page.getByRole("option", { name: to, exact: true }).click();
  await expect(
    page
      .getByRole("complementary", { name: "Task", exact: true })
      .getByRole("button", { name: `Status: ${to}`, exact: true }),
  ).toBeVisible();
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
  info: TestInfo,
) {
  for (const page of [member, owner]) await projectRow(page, renamed).getByRole("link").click();
  const status = (label: string) =>
    member.getByRole("group", { name: "Project properties" }).getByText(label, { exact: true });
  await expect(status("Planned")).toBeVisible();
  const project = (await readProjects(fixture)).find(({ name }) => name === renamed);
  if (!project) throw new Error("Expected the Project.");
  const outcome = { id: crypto.randomUUID(), projectId: project.id };
  await fixture.client.mutate({
    type: ADD_OUTCOME_MUTATION,
    mutationId: crypto.randomUUID(),
    payload: { ...outcome, sentence: "The ledger handles card payments" },
  });
  await member.getByRole("button", { name: "Add Task", exact: true }).click();
  const task = member.getByRole("textbox", { name: "Task title" });
  await task.fill(taskTitle);
  await task.press("Enter");
  await expect(member.getByRole("button", { name: taskTitle, exact: true })).toBeVisible();
  await member.context().setOffline(true);
  await expect(member.locator(offlineStatus)).toContainText("Offline");
  await changeTaskStatus(member, "Todo", "In progress");
  await expect(status("In progress")).toBeVisible();
  await expect(owner.getByRole("group", { name: "Project properties" })).toContainText("Planned");
  await member.context().setOffline(false);
  await openProjectActivity(member);
  await openProjectActivity(owner);
  for (const page of [member, owner]) {
    const started = activity(page)
      .getByRole("listitem")
      .filter({ hasText: "Moved to In progress" });
    await expect(started).toContainText("Sigo");
  }

  await member.getByRole("button", { name: "Close Activity" }).click();
  await owner.getByRole("button", { name: "Close Activity" }).click();
  await expect(member.locator('[data-slot="task-toast"]')).toHaveCount(0, { timeout: 9_000 });
  await scanProject(member.locator(projectDetails), "tasks", info);
  await changeTaskStatus(member, "In progress", "Done");
  await fixture.client.mutate({
    type: MARK_MET_MUTATION,
    mutationId: crypto.randomUUID(),
    payload: outcome,
  });
  const decision = "Post refunds through LedgerClient";
  const evidence = "12 checks passed";
  await fixture.client.mutate({
    type: ADD_EVIDENCE_MUTATION,
    mutationId: crypto.randomUUID(),
    payload: {
      id: crypto.randomUUID(),
      projectId: project.id,
      outcomeId: outcome.id,
      kind: "check",
      command: "pnpm test ledger",
      summary: evidence,
    },
  });
  await fixture.client.mutate({
    type: ADD_DECISION_MUTATION,
    mutationId: crypto.randomUUID(),
    payload: { id: crypto.randomUUID(), projectId: project.id, text: decision },
  });
  const banner = (page: Page) => page.getByText("Is this what you wanted?", { exact: true });
  const complete = (page: Page) =>
    page.getByRole("button", { name: "Finish Project", exact: true });
  await expect(complete(member)).toBeVisible();
  await expect(status("In progress")).toBeVisible();
  await expect(banner(owner)).toBeVisible();
  await expect(complete(owner)).toBeVisible();
  await member.context().setOffline(true);
  await expect(member.locator(offlineStatus)).toContainText("Offline");
  await openProjectActivity(member);
  await expect(activity(member)).toContainText("Marked The ledger handles card payments as met");
  await expect(activity(member)).not.toContainText("PAY-1");
  await member.context().setOffline(false);
  await expect(member.locator(offlineStatus)).toHaveCount(0);
  await member.getByRole("button", { name: "Close Activity" }).click();
  await scanProject(member.locator(projectDetails), "met", info);

  const url = member.url();
  const shot = (state: string) =>
    captureProjectDesign(member, "web", "DeskProjectHome", {
      state,
      pinned: "false",
      text: "100",
      width: "wide",
    });
  for (const [action, state, back, board] of [
    ["Pause Project", "Paused", "Continue", "paused"],
    ["Cancel Project", "Canceled", "Reopen", "canceled"],
    ["Finish Project", "Completed", "Reopen", "finished"],
  ] as const) {
    if (action === "Finish Project") await complete(member).click();
    else {
      await member.getByRole("button", { name: "Project actions" }).click();
      if (action === "Pause Project") await shot("menu");
      await member.getByRole("menuitem", { name: action, exact: true }).click();
    }
    await expect(status(state)).toBeVisible();
    await expect(complete(member)).toHaveCount(0);
    await expect(
      member.getByRole("heading", { name: `Project ${board}`, exact: true }),
    ).toBeVisible();
    await expect(member.getByRole("textbox", { name: "What is missing?" })).toHaveCount(0);
    await expect(member.getByRole("button", { name: /New Bot/ })).toHaveCount(0);
    await expect(member.getByRole("button", { name: /Reopen|Continue/ })).toHaveCount(1);
    await shot(board);
    await expect(
      member.getByText("The ledger handles card payments", { exact: true }),
    ).toBeVisible();
    await expect(member.getByText("1 finished", { exact: true })).toBeVisible();
    await expect(member.getByRole("list", { name: "Evidence" })).toContainText(evidence);
    await expect(member.getByText(decision, { exact: true })).toBeVisible();
    await expect(owner.getByRole("button", { name: back, exact: true })).toBeVisible();
    expect(member.url()).toBe(url);
    await member.getByRole("button", { name: back, exact: true }).click();
    await expect(status("In progress")).toBeVisible();
    await expect(complete(member)).toBeVisible();
    expect(member.url()).toBe(url);
  }
  await complete(member).click();
  await expect(status("Completed")).toBeVisible();
  await expect(banner(owner)).toHaveCount(0);
  await openProjectActivity(owner);
  await expect(
    activity(owner).getByRole("listitem").filter({ hasText: "Moved to Completed" }).first(),
  ).toContainText("Mei");
}

async function verifyDeletion(
  member: Page,
  owner: Page,
  fixture: ProjectAcceptance,
  platform: ProjectPlatform,
  info: TestInfo,
) {
  await member.getByRole("button", { name: "New Document", exact: true }).click();
  const dialog = member.getByRole("dialog", { name: "New Document" });
  await dialog.getByRole("textbox", { name: "Document title" }).fill(documentTitle);
  await dialog.getByRole("button", { name: "Create Document" }).click();

  await expect(member.getByRole("link", { name: new RegExp(documentTitle) })).toBeVisible();
  await scanProject(member.locator(projectDetails), "documents", info);

  const exactLink = member.url();
  await member.getByRole("button", { name: "Project actions" }).click();
  await member.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(member.getByRole("alertdialog")).toHaveCount(0);
  await expect(member.getByRole("button", { name: /^Undo/ })).toBeVisible();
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
  await captureProjectDesign(member, platform, "DeskProjectDetail", { state: "deleted" }, [
    "wide",
    "narrow",
  ]);
  await deleted(member).getByRole("link", { name: "Back to Projects" }).click();
  await expect(projectRow(member, "Offline confirmed")).toBeVisible();
  await expect(projectRow(member, renamed)).toHaveCount(0);
  await fixture.demoteMember();
  await member.goto(exactLink);
  await expect(deleted(member)).toBeVisible();
  await expect(restore(member)).toHaveCount(0);

  await restore(owner).click();
  await openProjectActivity(owner);
  await expect(activity(owner).getByRole("listitem").first()).toContainText("Restored the Project");
  await expect(activity(owner).getByRole("listitem").first()).toContainText("Leen");
  await expect(
    activity(owner).getByRole("listitem").filter({ hasText: "Deleted the Project" }),
  ).toContainText("Mei");
  await expect(member.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
  await expect(
    member.getByRole("group", { name: "Project properties" }).getByRole("button"),
  ).toHaveCount(0);
  await member.getByRole("button", { name: "Project actions" }).click();
  await expect(member.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
  await expect(member.getByRole("menuitem", { name: "Delete", exact: true })).toHaveCount(0);
  await member.keyboard.press("Escape");
  await expect(member.getByRole("button", { name: /^Edit Goal/ })).toHaveCount(0);
  await expect(member.getByText("Each shop can download a receipt.")).toBeVisible();
  await scanProject(member.locator(projectDetails), "guest", info);
  await expect(member.getByText("1 finished")).toBeVisible();
  await expect(member.getByRole("button", { name: "Add Task", exact: true })).toHaveCount(0);
  await expect(member.getByRole("link", { name: new RegExp(documentTitle) })).toBeVisible();
  await expect(member.getByRole("button", { name: "New Document", exact: true })).toHaveCount(0);
  await member.getByRole("link", { name: "All Projects", exact: true }).click();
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
    const creation = member.getByRole("region", { name: "New Project" });
    await expect(creation.getByRole("textbox")).toBeFocused();
    await scanProject(creation, "new-project", info);
    await creation.getByRole("button", { name: "All Projects", exact: true }).click();
    await expect(member.getByRole("button", { name: "New Project", exact: true })).toBeFocused();
    await createProject(member, initialName);
    const oldReference = new URL(member.url()).searchParams.get("project");
    expect(oldReference).toMatch(/^payments-v2-[a-f0-9]{12}$/);
    await expect(projectRow(owner, initialName)).toBeVisible();
    await projectRow(owner, initialName).getByRole("link").click();
    await expect(owner.getByRole("heading", { name: initialName, exact: true })).toBeVisible();

    await scanProject(member.locator(projectDetails), "home", info);
    const beforeRename = await owner.evaluate(() => performance.timeOrigin);
    await renameProject(member, initialName, renamed);
    await expect(owner.getByRole("heading", { name: renamed, exact: true })).toBeVisible();
    expect(await owner.evaluate(() => performance.timeOrigin)).toBe(beforeRename);
    const canonical = `payments-refresh-${oldReference?.slice(-12)}`;
    await owner.goto(fixture.workspaceUrl(owner.url(), oldReference!));
    await expect(owner).toHaveURL((url) => url.searchParams.get("project") === canonical);
    await expect(owner.getByRole("heading", { name: renamed, exact: true })).toBeVisible();

    await verifyGoal(member, owner, fixture);
    await verifyOfflineQueue(owner, member, fixture);
    await scanProject(member.getByRole("region", { name: "Payments Projects" }), "list", info);
    await verifyCompletion(member, owner, fixture, info);
    await verifyDeletion(member, owner, fixture, platform, info);
  } finally {
    await fixture.dispose();
  }
}

test("Integrated Project lifecycle, two editors, offline sync and Guest permissions", async ({
  browser,
}, info) => {
  test.skip(!process.env.SIGO_TEST_HC, "Requires an isolated hc core (SIGO_TEST_HC).");
  test.setTimeout(180_000);
  await verifyProjectAcceptance(browser, "web", info);
});
