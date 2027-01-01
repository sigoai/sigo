import { expect, test, type Page } from "@playwright/test";

import {
  CREATE_MANY_TASKS_MUTATION,
  UPDATE_TASK_MUTATION,
  type TaskRelation,
} from "../../contexts/tasks/src/contract.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

test.describe.configure({ timeout: 90_000 });

const refund = "Refund flow for partial captures";
const report = "Download the payout report by month";
const payouts = "Reconcile failed payouts";
const audit = "Audit payout CSV export";
const retry = "Retry webhook deliveries with backoff";
const twoCards = "Refund fails when two cards paid";
const titles = [refund, report, payouts, audit, retry, twoCards];

/** PAY-1 to PAY-6 in the order of `titles`, then PAY-7 with PAY-8 inside. */
async function createTasks(fixture: ProjectAcceptance, relations: readonly TaskRelation[] = []) {
  const mutate = (type: string, payload: object) =>
    fixture.client.mutate({ mutationId: crypto.randomUUID(), type, payload });
  const statusIds = ["in_progress", "accepted", "planned", "backlog", "in_review", "planned"];
  await mutate(CREATE_MANY_TASKS_MUTATION, {
    tasks: [
      ...titles.map((title, index) => ({
        id: `t${String(index + 1)}`,
        title,
        statusId: `status_${statusIds[index] ?? "planned"}`,
      })),
      { id: "parent", title: "Safari checkout fixes" },
      { id: "child", title: "Fix Safari pay click", parentTaskId: "parent" },
    ],
    relations,
  });
  return mutate;
}

const blocks = (taskId: string, relatedTaskId: string): TaskRelation => ({
  kind: "blocked_by",
  taskId,
  relatedTaskId,
});

async function openTask(page: Page, title: string) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.locator('[data-slot="task-row"]').getByRole("link", { name: title }).click();
  await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
}

const facts = (page: Page) => page.getByRole("region", { name: "Relations" });
/** A row by how it begins, such as `Blocked by PAY-1`. Its cross is named after it. */
const related = (page: Page, name: string) =>
  facts(page).getByRole("button", { name: new RegExp(`^${name} `) });
const toast = (page: Page) => page.locator('[data-slot="task-toast"]');
const picker = (page: Page, name: string) => page.getByRole("dialog", { name: `${name}...` });

async function openMarkAs(page: Page) {
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Mark as" }).hover();
}

test("marks relations from the menu and the keyboard, shows what a Task waits on, and undoes", async ({
  browser,
}) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    const mutate = await createTasks(fixture, [blocks("t4", "t3"), blocks("t4", "t1")]);
    const page = await fixture.openMember();
    await openTask(page, payouts);

    await openMarkAs(page);
    const blockedBy = page.getByRole("menuitem", { name: /^Blocked by/ });
    await expect(blockedBy).toContainText("M B");
    await blockedBy.hover();
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "mark-as", width: "wide" });
    // A change of the theme for the picture closes the menu.
    if (!(await blockedBy.isVisible())) {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await openMarkAs(page);
    }
    await blockedBy.click();
    await picker(page, "Blocked by").getByRole("option", { name: refund }).click();
    await expect(toast(page)).toContainText("PAY-3 is blocked by PAY-1");
    await expect(related(page, "Blocked by PAY-1")).toBeVisible();
    await expect(page.getByText("Waiting on PAY-1", { exact: true })).toBeVisible();
    await expect(page.getByText("marked it as blocked by PAY-1")).toBeVisible();

    // The keys do the same, and a Task that waits for this one says why it cannot be chosen.
    await page.keyboard.press("m");
    await page.keyboard.press("b");
    const dialog = picker(page, "Blocked by");
    await expect(dialog.getByRole("option", { name: audit })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await expect(dialog.getByRole("option", { name: audit })).toContainText("Waits for this");
    await expect(dialog.getByRole("option", { name: refund })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await captureProjectDesign(page, "web", "DeskTaskDetail", {
      state: "relation-picker",
      width: "wide",
    });
    await dialog.getByRole("combobox").fill("payout report");
    await page.keyboard.press("Enter");
    await expect(related(page, "Blocked by PAY-2")).toBeVisible();
    // PAY-2 is done, so only PAY-1 holds.
    await expect(page.getByText("Waiting on PAY-1", { exact: true })).toBeVisible();
    await page.keyboard.press("m");
    await page.keyboard.press("r");
    await picker(page, "Related to").getByRole("option", { name: retry }).click();
    await expect(related(page, "Related to PAY-5")).toBeVisible();
    await expect(related(page, "Blocking PAY-4")).toBeVisible();
    await toast(page)
      .getByRole("button", { name: /Close|Dismiss/ })
      .click();
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "blocked" }, [
      "wide",
      "narrow",
    ]);

    const row = related(page, "Blocked by PAY-1");
    await row.hover();
    await captureProjectDesign(page, "web", "DeskTaskDetail", {
      state: "relation-remove",
      width: "wide",
    });
    await page.getByRole("button", { name: `Remove: Blocked by PAY-1 ${refund}` }).click();
    await expect(toast(page)).toContainText("PAY-3 is no longer blocked by PAY-1");
    await expect(page.getByText(/^Waiting on/)).toHaveCount(0);
    await page.keyboard.press(`${projectMod}+z`);
    await expect(row).toBeVisible();
    await expect(page.getByText("Waiting on PAY-1", { exact: true })).toBeVisible();

    // The list counts what holds each Task, and lets go when the blocker is done.
    await page.getByLabel("Breadcrumb").getByRole("button", { name: "Payments" }).click();
    const listRow = (title: string) =>
      page.locator('[data-slot="task-row"]').filter({ hasText: title });
    await expect(listRow(payouts).getByRole("img", { name: "Waiting on PAY-1" })).toHaveText("1");
    await expect(
      listRow(audit).getByRole("img", { name: /^Waiting on PAY-\d and PAY-\d$/ }),
    ).toHaveText("2");
    await captureProjectDesign(page, "web", "DeskTaskList", { state: "all", width: "wide" });
    await mutate(UPDATE_TASK_MUTATION, { id: "t1", statusId: "status_accepted" });
    await expect(listRow(payouts).getByRole("img", { name: /^Waiting on/ })).toHaveCount(0);
    await expect(listRow(audit).getByRole("img", { name: "Waiting on PAY-3" })).toHaveText("1");
  } finally {
    await fixture.dispose();
  }
});

test("a duplicate goes to its status and comes back, and relations open the other Task", async ({
  browser,
}) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    await createTasks(fixture);
    const page = await fixture.openMember();
    await openTask(page, twoCards);
    await page.keyboard.press("m");
    await page.keyboard.press("m");
    await picker(page, "Duplicate of").getByRole("option", { name: refund }).click();
    await expect(toast(page)).toContainText("PAY-6 is a duplicate of PAY-1");
    const status = page.getByRole("button", { name: /^Status: / });
    await expect(status).toHaveAccessibleName("Status: Duplicate");
    await expect(page.getByText("marked it as a duplicate of PAY-1")).toBeVisible();
    await captureProjectDesign(page, "web", "DeskTaskDetail", {
      state: "duplicate",
      width: "wide",
    });

    await related(page, "Duplicate of PAY-1").click();
    await expect(page.getByRole("heading", { name: refund, level: 1 })).toBeVisible();
    await related(page, "Duplicates PAY-6").click();
    await expect(page.getByRole("heading", { name: twoCards, level: 1 })).toBeVisible();
    await page.getByRole("button", { name: `Remove: Duplicate of PAY-1 ${refund}` }).click();
    await expect(status).toHaveAccessibleName("Status: Todo");
    await expect(facts(page)).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});

test("a parent cannot be chosen, a refused relation is taken back, and a Guest only reads", async ({
  browser,
}) => {
  const fixture = await startProjectAcceptance(browser);
  try {
    const mutate = await createTasks(fixture, [blocks("child", "t1")]);
    const page = await fixture.openMember();
    await openTask(page, "Fix Safari pay click");
    await page.keyboard.press("m");
    await page.keyboard.press("x");
    const dialog = picker(page, "Blocking");
    await expect(dialog.getByRole("option", { name: /^PAY-7/ })).toContainText("Parent");
    await expect(dialog.getByRole("option", { name: refund })).toContainText("This waits for it");

    // Someone else closes the circle while the picker is open, and this browser does not know yet.
    await page.context().setOffline(true);
    await dialog.getByRole("option", { name: payouts }).click();
    const relation = related(page, "Blocking PAY-3");
    await expect(relation).toBeVisible();
    await mutate("tasks.changeRelations", { add: [blocks("child", "t3")] });
    await page.context().setOffline(false);
    await expect(toast(page)).toContainText("PAY-8 already waits for PAY-3", { timeout: 20_000 });
    await expect(relation).toHaveCount(0);
    await expect(related(page, "Blocked by PAY-3")).toBeVisible();

    const guest = await fixture.openGuest();
    await openTask(guest, "Fix Safari pay click");
    await expect(related(guest, "Blocked by PAY-1")).toBeVisible();
    await expect(guest.getByRole("button", { name: /^Remove: / })).toHaveCount(0);
    await guest.keyboard.press("m");
    await guest.keyboard.press("b");
    await expect(guest.getByRole("dialog")).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});
