import { expect, test, type Browser } from "@playwright/test";

import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { CREATE_PROJECT_MUTATION } from "../../contexts/workspaces/src/contract.ts";
import {
  projectViewport,
  startProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { dragTaskPointer } from "./task-pointer-drag.ts";

async function verifyTaskProjects(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const { client } = fixture;
    const paymentsId = "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    const payoutsId = "770a1cdc-c11b-4c1f-98ac-ba8c680e45f9";
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_PROJECT_MUTATION,
      payload: {
        id: paymentsId,
        name: "Payments v2",
        status: "planned",
        icon: "card",
        color: "tile-3",
      },
    });
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_PROJECT_MUTATION,
      payload: { id: payoutsId, name: "Instant payouts", status: "paused", icon: "bolt" },
    });
    const rootTaskId = crypto.randomUUID();
    const today = new Date().toISOString().slice(0, 10);
    for (const payload of [
      { id: rootTaskId, title: "Fix Safari pay click", dueDate: today },
      { id: crypto.randomUUID(), title: "Check fees", parentTaskId: rootTaskId },
      { id: crypto.randomUUID(), title: "Reconcile failed payouts", projectId: payoutsId },
      { id: crypto.randomUUID(), title: "Update pricing copy" },
      { id: crypto.randomUUID(), title: "Previous payment release", statusId: "status_accepted" },
    ]) {
      await client.mutate({ mutationId: crypto.randomUUID(), type: CREATE_TASK_MUTATION, payload });
    }

    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await expect(page.getByRole("tab", { name: "Tasks", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const tasksUrl = page.url();
    const taskLink = (title: string) => page.getByRole("link", { name: new RegExp(title) });

    const rootLink = page.getByRole("link", { name: /^PAY-1 Fix Safari pay click,/ });
    await rootLink.click();
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Move to Project" }).hover();
    await page.getByRole("menuitemradio", { name: "Payments v2" }).click();
    const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
    await expect(breadcrumb).toContainText(/Payments v2\s*\/\s*PAY-1/);
    await expect(page.getByRole("button", { name: "Project: Payments v2" })).toBeVisible();
    const parentProperties = page.getByRole("complementary", { name: "Properties" });
    await parentProperties.getByRole("button", { name: "Status: Planned" }).click();
    await page.getByRole("option", { name: "In progress" }).click();
    await expect(page.getByRole("button", { name: "Status: In progress" })).toBeVisible();
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "project" }, [
      "wide",
      "narrow",
    ]);
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Move to Project" }).hover();
    await expect(page.getByRole("menuitemradio", { name: "Payments v2" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "project-menu" }, [
      "wide",
      "narrow",
    ]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    await page.goto(tasksUrl);
    await taskLink("Check fees").click();
    const properties = page.getByRole("complementary", { name: "Properties" });
    await expect(properties).toContainText("Follows PAY-1");
    await expect(properties).toContainText("Payments v2");
    await expect(properties.getByRole("button", { name: /^Project/ })).toHaveCount(0);
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "sub-task" }, [
      "wide",
      "narrow",
    ]);

    if (platform === "desktop") {
      const widths = ["wide", "narrow"] as const;
      await page.getByRole("button", { name: /Sub-task of PAY-1 Fix Safari pay click/ }).click();
      const section = page.getByRole("region", { name: "Sub-tasks" });
      await section.getByRole("button", { name: "0/1 sub-tasks completed" }).hover();
      await expect(page.getByRole("tooltip")).toContainText("Planned");
      await captureProjectDesign(
        page,
        platform,
        "DeskTaskDetail",
        { state: "progress-tip" },
        widths,
      );

      await section.getByRole("button", { name: "Add sub-tasks" }).click();
      const composer = section.getByRole("group", { name: "Sub-task composer" });
      await composer.getByRole("textbox", { name: "Sub-task title" }).fill("Verify card state");
      await composer.getByRole("button", { name: "Expand to New Task" }).click();
      const subTaskDialog = page.getByRole("dialog", { name: "New sub-task" });
      await expect(subTaskDialog.getByText("Payments v2", { exact: true })).toBeVisible();
      await captureProjectDesign(page, platform, "DeskNewTask", { state: "sub-task" }, widths);
      await subTaskDialog.getByRole("button", { name: /^Create sub-task/ }).click();

      await section.getByRole("button", { name: "Check fees", exact: true }).click();
      await page.getByRole("button", { name: "0/2 sub-tasks completed. Show siblings" }).click();
      await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "siblings" }, widths);
      await page.getByRole("menuitem", { name: /Verify card state/ }).click();
      await expect(
        page.getByRole("heading", { level: 1, name: "Verify card state" }),
      ).toBeVisible();
    }

    await breadcrumb.getByRole("button", { name: "Payments v2", exact: true }).click();
    await expect(page.getByRole("button", { name: "Status: In progress" })).toBeVisible();
    await page.getByRole("tab", { name: /^Tasks \d/ }).click();
    await expect(rootLink).toBeVisible();
    await expect(taskLink("Check fees")).toBeVisible();
    await expect(taskLink("Reconcile failed payouts")).toHaveCount(0);
    await captureProjectDesign(page, platform, "DeskProjectDetail", { state: "tasks" }, [
      "wide",
      "narrow",
    ]);
    await page.getByRole("radio", { name: "Kanban" }).click();
    await page.getByRole("button", { name: "Display", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Ordering/ }).hover();
    await page.getByRole("menuitemradio", { name: "Manual", exact: true }).click();
    await expect(page.getByRole("region", { name: "In progress", exact: true })).toContainText(
      "Fix Safari pay click",
    );
    const planColumn = page.getByRole("region", { name: "Planned", exact: true });
    const feeCard = planColumn.getByRole("article").filter({ hasText: "Check fees" });
    const inProgressColumn = page.getByRole("region", { name: "In progress", exact: true });
    await dragTaskPointer(page, feeCard.getByRole("link"), inProgressColumn);
    await expect(inProgressColumn.getByText("Status → In progress", { exact: true })).toBeVisible();
    await captureProjectDesign(
      page,
      platform,
      "DeskProjectDetail",
      { state: "drag-manual" },
      ["wide"],
      { includeTaskToast: true },
    );
    await page.mouse.up();
    await expect(inProgressColumn).toContainText("Check fees");
    await page.getByRole("radio", { name: "List" }).click();

    await page.getByRole("button", { name: "New Task", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New Task" });
    await expect(dialog.getByRole("button", { name: "Project: Payments v2" })).toBeVisible();
    await dialog.getByRole("textbox", { name: "Title" }).fill("Retry ledger posts");
    await dialog.getByRole("button", { name: /Create Task/ }).click();
    await expect(taskLink("Retry ledger posts")).toBeVisible();

    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const filters = page.getByRole("toolbar", { name: "Filters" });
    await filters.getByRole("button", { name: "Project", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Payments v2" }).click();
    await expect(rootLink).toBeVisible();
    await expect(taskLink("Update pricing copy")).toHaveCount(0);
    await page.keyboard.press("Escape");
    const projectChip = filters.getByRole("button", { name: "Project Payments v2" });
    await expect(projectChip).toBeVisible();
    await page.setViewportSize({ ...projectViewport, width: 1100 });
    await expect(projectChip).toBeVisible();
    await expect(filters.getByRole("button", { name: "Priority", exact: true })).toBeHidden();
    await filters.getByRole("button", { name: "Filter", exact: true }).click();
    await page.getByRole("menuitem", { name: "Priority", exact: true }).press("ArrowRight");
    await expect(page.getByRole("menuitem", { name: "High", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.setViewportSize(projectViewport);
    await filters.getByText(/\d open/).click();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "project-filter" },
      ["wide", "narrow"],
    );

    await page.getByRole("button", { name: "New Task", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Project: Payments v2" })).toBeVisible();
    await captureProjectDesign(page, platform, "DeskNewTask", { state: "project" });
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await filters.getByRole("button", { name: "Clear the Project filter", exact: true }).click();
    await filters.getByRole("radio", { name: "Kanban" }).click();
    const acceptedColumn = page.getByRole("button", { name: /Accepted\s*1\s*Task/ });
    await expect(acceptedColumn).toHaveAttribute("aria-expanded", "false");
    await acceptedColumn.press("Enter");
    const accepted = page.getByRole("region", { name: "Accepted", exact: true });
    await expect(accepted.getByRole("link", { name: /Previous payment release/ })).toBeVisible();
    await acceptedColumn.click();
    await expect(accepted).toHaveCount(0);
    const card = page.getByRole("article").filter({ has: taskLink("Fix Safari pay click") });
    await expect(card.getByTitle("Due date")).toHaveCSS("border-top-width", "0px");
    await expect(card.locator("a button, a a")).toHaveCount(0);
    await filters.getByText(/\d open/).click();
    await captureProjectDesign(page, platform, "DeskTaskList", { tab: "tasks", state: "board" }, [
      "wide",
      "narrow",
    ]);
    await filters.getByRole("radio", { name: "List" }).click();

    await filters.getByRole("button", { name: "Display" }).click();
    await page.getByRole("menuitemradio", { name: "Project", exact: true }).click();
    await expect(page.getByRole("heading", { name: /\bPayments v2 \d+$/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: /\bInstant payouts \d+$/ })).toBeVisible();
    await expect(page.getByRole("heading", { name: /\bNo Project \d+$/ })).toBeVisible();
    await filters.getByRole("button", { name: "Display" }).click();
    await expect(page.getByRole("menu", { name: "Display" })).toBeVisible();
    await captureProjectDesign(page, platform, "DeskTaskList", {
      tab: "tasks",
      state: "project-group",
    });
  } finally {
    await fixture.dispose();
  }
}

test("Task membership, filters, and creation in a Project", async ({ browser }) => {
  test.setTimeout(90_000);
  await verifyTaskProjects(browser, "web");
});

test("Project Tasks and scoped capture in Electron @desktop", async ({ browser }) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires an Electron graphical session.");
  test.setTimeout(120_000);
  await verifyTaskProjects(browser, "desktop");
});
