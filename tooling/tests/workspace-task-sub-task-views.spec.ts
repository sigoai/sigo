import { expect, test, type Browser, type Page } from "@playwright/test";

import { CREATE_TASK_MUTATION, createTaskResultSchema } from "../../contexts/tasks/src/contract.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { taskViewTab } from "./task-toolbar.ts";

const OPEN_PALETTE = process.platform === "darwin" ? "Meta+k" : "Control+Shift+K";
const widths = ["wide", "narrow"] as const;

async function chooseSubTasks(page: Page, mode: "Nested" | "Flat" | "Hidden") {
  await page.getByRole("button", { name: "Display", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Sub-tasks/ }).press("ArrowRight");
  await page.getByRole("menuitemradio", { name: mode, exact: true }).click();
}

/** Tasks with sub-tasks alone, saved as a View and still there after a reload. */
async function verifySubTaskFilter(page: Page, shot: (state: string) => Promise<void>) {
  const rows = page.locator('[data-slot="task-row"]');
  const parents = ["PAY-1", "PAY-2", "PAY-3", "PAY-4"];
  const shown = () =>
    rows
      .locator('a[href*="/tasks/PAY-"]')
      .evaluateAll((links) =>
        links.map((link) => /PAY-\d+/.exec(link.getAttribute("href") ?? "")?.[0] ?? ""),
      )
      .then((hrefs) => hrefs.toSorted((left, right) => left.localeCompare(right)));
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: "Has sub-tasks" }).click();
  await expect.poll(shown).toEqual(parents);
  await shot("filter-sub-tasks");

  await page.getByRole("button", { name: "Save as View…" }).click();
  const form = page.getByRole("dialog", { name: "New View" });
  await form.getByRole("textbox", { name: "Name" }).fill("Parents");
  await form.getByRole("textbox", { name: "Name" }).press("Enter");
  await expect(taskViewTab(page, "Parents, only you")).toHaveAttribute("aria-current", "page");
  await page.reload();
  await expect.poll(shown).toEqual(parents);
  await expect(page.getByRole("button", { name: "Clear the Has sub-tasks filter" })).toBeVisible();
  await taskViewTab(page, "All tasks").click();
  await expect(rows.filter({ has: page.locator('a[href*="/tasks/PAY-6?"]') })).toHaveCount(1);
}

async function verifyTaskViews(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const rootId = crypto.randomUUID();
    const reviewId = crypto.randomUUID();
    const childId = crypto.randomUUID();
    const grandchildId = crypto.randomUUID();
    for (const payload of [
      {
        id: rootId,
        title: "Safari checkout fixes",
        statusId: "status_in_progress",
        priority: "low",
      },
      {
        id: reviewId,
        title: "Fix Safari pay click",
        statusId: "status_in_review",
        parentTaskId: rootId,
        assignee: { kind: "member", accountId: fixture.member.accountId },
        priority: "urgent",
      },
      {
        id: childId,
        title: "Replace the passive event listener",
        priority: "medium",
        statusId: "status_in_progress",
        parentTaskId: reviewId,
      },
      {
        id: grandchildId,
        title: "Rebind when the payment window closes",
        priority: "medium",
        statusId: "status_in_progress",
        parentTaskId: childId,
      },
      {
        id: crypto.randomUUID(),
        title: "Cover the rebind with a WebKit test",
        priority: "medium",
        statusId: "status_in_progress",
        parentTaskId: grandchildId,
      },
      {
        id: crypto.randomUUID(),
        title: "Safari 16 Apple Pay sheet fallback",
        statusId: "status_planned",
        parentTaskId: rootId,
        assignee: { kind: "member", accountId: fixture.member.accountId },
      },
      {
        id: crypto.randomUUID(),
        title: "Reproduce the reports",
        statusId: "status_accepted",
        parentTaskId: rootId,
      },
      {
        id: crypto.randomUUID(),
        title: "Support older Safari",
        statusId: "status_canceled",
        parentTaskId: rootId,
      },
    ]) {
      const result = await fixture.client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_MUTATION,
        payload,
      });
      expect(createTaskResultSchema.parse(result.result).task.parentTaskId).toBe(
        payload.parentTaskId ?? null,
      );
    }

    const page = await fixture.openMember();
    const shot = (state: string) =>
      captureProjectDesign(page, platform, "DeskTaskList", { tab: "tasks", state }, widths);
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const taskRow = (identifier: string) =>
      page.locator('[data-slot="task-row"]').filter({
        has: page.locator(`a[href*="/tasks/${identifier}?"]`),
      });
    const parentTitle = (row: ReturnType<typeof taskRow>) =>
      row.locator('[data-slot="task-parent-title"]');
    const progress = (row: ReturnType<typeof taskRow>) =>
      row.getByRole("button", { name: "1/3 sub-tasks completed" });
    const root = taskRow("PAY-1");
    const review = taskRow("PAY-2");
    const child = taskRow("PAY-3");
    const grandchild = taskRow("PAY-4");
    const greatGrandchild = taskRow("PAY-5");
    const list = page.getByRole("region", { name: "Task groups" });
    const inReviewHeading = list.getByRole("heading", { name: "In review 1" });
    const inProgressHeading = list.getByRole("heading", { name: "In progress 4" });

    await expect(inReviewHeading).toBeVisible();
    await expect(inProgressHeading).toBeVisible();
    await expect(review).toHaveCount(1);
    // PAY-2 is in In review while its parent PAY-1 is in In progress: it stands alone with the parent title.
    await expect(review).toHaveAttribute("data-depth", "0");
    await expect(parentTitle(review)).toHaveCount(1);
    // Same-status descendants nest under their parent inside In progress.
    await expect(child).toHaveAttribute("data-depth", "0");
    await expect(parentTitle(child)).toHaveAttribute("title", "PAY-2 Fix Safari pay click");
    await expect(grandchild).toHaveAttribute("data-depth", "1");
    await expect(greatGrandchild).toHaveAttribute("data-depth", "2");
    await expect(root).toHaveAttribute("data-depth", "0");
    await expect(parentTitle(taskRow("PAY-6"))).toHaveAttribute(
      "title",
      "PAY-1 Safari checkout fixes",
    );
    await shot("nested");

    await progress(root).focus();
    await expect(page.getByRole("tooltip")).toContainText("Canceled, not counted");
    await shot("progress-tip");

    await child
      .getByRole("button", { name: "Collapse Replace the passive event listener" })
      .press("Enter");
    await expect(grandchild).toHaveCount(0);
    await expect(greatGrandchild).toHaveCount(0);
    await expect(child).toBeVisible();
    await page.reload();
    await expect(
      child.getByRole("button", { name: "Expand Replace the passive event listener" }),
    ).toBeVisible();
    await expect(grandchild).toHaveCount(0);
    await child
      .getByRole("button", { name: "Expand Replace the passive event listener" })
      .press("Enter");

    await taskViewTab(page, "My tasks").click();
    await expect(root).toHaveCount(0);
    await expect(review).toHaveCount(1);
    await expect(review).toHaveAttribute("data-depth", "0");
    await expect(parentTitle(review)).toHaveText("Safari checkout fixes");
    await shot("parent-filtered");
    await taskViewTab(page, "All tasks").click();

    await page.getByRole("button", { name: "Display", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Sub-tasks/ }).press("ArrowRight");
    await expect(page.getByRole("menuitemradio", { name: "Nested" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await shot("sub-tasks-display");
    await page.getByRole("menuitemradio", { name: "Flat" }).click();
    await expect(review).toHaveAttribute("data-depth", "0");
    await expect(parentTitle(review)).toHaveText("Safari checkout fixes");
    await expect(list.getByRole("link").first()).toHaveText(/Fix Safari pay click/);
    await shot("flat");

    await chooseSubTasks(page, "Nested");
    await verifySubTaskFilter(page, shot);
    await page.getByRole("radio", { name: "Kanban" }).click();
    const board = page.getByRole("region", { name: "Task Kanban" });
    const inReview = board.getByRole("region", { name: "In review" });
    const inProgress = board.getByRole("region", { name: "In progress" });
    await expect(board.getByRole("heading")).toHaveText([
      "Backlog0",
      "Todo1",
      "In progress4",
      "In review1",
      "Changes requested0",
    ]);
    await expect(inReview.locator('[data-slot="task-parent-title"]')).toHaveText(
      "Safari checkout fixes",
    );
    await expect(inProgress.getByRole("button", { name: "1/3 sub-tasks completed" })).toBeVisible();
    await expect(inProgress.getByRole("heading")).toHaveText("In progress4");
    await inProgress.getByRole("button", { name: "1/3 sub-tasks completed" }).focus();
    await expect(page.getByRole("tooltip")).toContainText("Canceled, not counted");
    await shot("sub-tasks-board");

    await chooseSubTasks(page, "Hidden");
    await expect(inReview.getByRole("heading")).toHaveText("In review0");
    await expect(inProgress.getByRole("heading")).toHaveText("In progress1");
    await expect(inProgress.getByRole("button", { name: "1/3 sub-tasks completed" })).toBeVisible();
    await page.getByRole("radio", { name: "List", exact: true }).click();
    await expect(list.getByRole("heading", { name: "In progress 1" })).toBeVisible();
    await expect(review).toHaveCount(0);
    await expect(progress(root)).toBeVisible();
    await shot("hidden");
    await page.reload();
    await expect(list.getByRole("heading", { name: "In progress 1" })).toBeVisible();

    await page.keyboard.press(OPEN_PALETTE);
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("combobox").fill("Fix Safari pay click");
    const result = palette
      .locator('[data-kind="task"]')
      .filter({ hasText: "PAY-2 Fix Safari pay click" });
    await expect(result).toHaveCount(1);
    await expect(result.locator('[data-slot="task-parent-title"]')).toHaveText(
      "Safari checkout fixes",
    );
    await palette.getByRole("combobox").press("Enter");
    await expect(page).toHaveURL(/PAY-2/);
    await expect(page.getByRole("button", { name: "Sub-tasks", exact: true })).toBeVisible();
  } finally {
    await fixture.dispose();
  }
}

test("Sub-task display on the Web", async ({ browser }) => {
  test.setTimeout(160_000);
  await verifyTaskViews(browser, "web");
});
