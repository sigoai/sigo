import { expect, test } from "@playwright/test";

import { createEnvironment, link } from "../../apps/server/test/environments.ts";
import {
  CREATE_TASK_MUTATION,
  END_TASK_WORK_MUTATION,
  GET_TASK_CONTEXT_QUERY,
  START_TASK_WORK_MUTATION,
  taskContextSchema,
  type TaskWorkOutcome,
} from "../../contexts/tasks/src/contract.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { dragTaskPointer } from "./task-pointer-drag.ts";

test("See who started work and confirm before ending it", async ({ browser }) => {
  test.setTimeout(90_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const { client, service, owner } = fixture;
    const computer = createEnvironment();
    const environmentName = "Leen's MacBook";
    expect((await link(service, owner, computer, environmentName)).status).toBe(200);
    const taskId = crypto.randomUUID();
    await client.mutate({
      type: CREATE_TASK_MUTATION,
      mutationId: crypto.randomUUID(),
      payload: { id: taskId, title: "Refund flow for partial captures" },
    });
    const start = async () => {
      const mutationId = crypto.randomUUID();
      await client.mutate({
        type: START_TASK_WORK_MUTATION,
        mutationId,
        payload: {
          taskId,
          environmentId: computer.id,
          agentName: "Claude Code",
          startedAt: Date.now() - 150 * 60_000,
        },
      });
      return mutationId;
    };
    const page = await fixture.openOwner();
    const guest = await fixture.openGuest();
    const name = "Claude Code on Leen's MacBook";
    const taskName = /Refund flow for partial captures/;
    const row = page.locator('[data-slot="task-row"]', { hasText: taskName });
    for (const viewer of [page, guest]) {
      await viewer.getByRole("tab", { name: "Tasks", exact: true }).click();
      await expect(viewer.getByRole("link", { name: taskName })).toBeVisible();
      await expect(viewer.getByText(name, { exact: false })).toHaveCount(0);
    }
    const end = async (workId: string, outcome: TaskWorkOutcome) => {
      await client.mutate({
        type: END_TASK_WORK_MUTATION,
        mutationId: crypto.randomUUID(),
        payload: { taskId, environmentId: computer.id, workId, outcome },
      });
    };
    const workId = await start();
    await expect(row).toContainText(name + ", 2h");
    await captureProjectDesign(page, "web", "DeskTaskList", { state: "all" }, ["wide", "narrow"]);
    for (const viewer of [page, guest]) {
      await expect(viewer.getByText(name + ", 2h")).toBeVisible();
      await viewer.getByRole("link", { name: taskName }).click();
      const properties = viewer.getByRole("complementary", { name: "Properties" });
      await expect(properties).toContainText(name);
      await expect(properties).toContainText("Started 2 hours ago");
      await expect(properties).not.toContainText(/running|working|online|offline/i);
    }
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "working" }, [
      "wide",
      "narrow",
    ]);
    const activity = page.getByRole("region", { name: "Activity" });
    await expect(activity).toContainText("Claude Code started on Leen's MacBook");
    await expect(activity).not.toContainText("Leen Claude Code");
    await end(workId, "abandoned");
    await expect(activity).toContainText("Claude Code could not finish on Leen's MacBook");
    await expect(page.getByRole("complementary", { name: "Properties" })).not.toContainText(name);
    await end(await start(), "lost");
    await expect(activity).toContainText("Claude Code ended on Leen's MacBook without a report");
    await end(await start(), "completed");
    await expect(activity).toContainText("Claude Code finished on Leen's MacBook");
    const properties = page.getByRole("complementary", { name: "Properties" });
    const guestProperties = guest.getByRole("complementary", { name: "Properties" });
    const assignee = properties.getByRole("button", { name: "Assignee: Leen" });
    const picker = page.getByRole("dialog", { name: "Assignee", exact: true });
    const confirm = page.getByRole("alertdialog");
    const ask = async (action: string, state: string, title: string) => {
      await assignee.click({ timeout: 5_000 });
      await picker.getByRole("option", { name: action, exact: true }).click();
      await expect(confirm).toHaveAccessibleName(title);
      await expect(confirm).toContainText(
        `This ends the work of ${name}. Sigo does not stop the agent, and its files stay there.`,
      );
      await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
      await captureProjectDesign(confirm, "web", "AssigneePicker", { state });
      await captureProjectDesign(page, "web", "DeskTaskDetail", { state }, ["wide", "narrow"]);
    };
    await start();
    await expect(properties).toContainText(name);
    // Only the person whose work it is can end it, and it stays their Task.
    const agent = page.getByRole("button", { name: `Agent: ${name}` });
    await expect(guestProperties).toContainText(name);
    await expect(guest.getByRole("button", { name: `Agent: ${name}` })).toHaveCount(0);
    const askToEnd = async () => {
      await agent.click();
      await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "agent-menu" });
      await page.getByRole("menuitem", { name: "End work…" }).click();
      await expect(confirm).toHaveAccessibleName("End the work on PAY-1?");
      await expect(confirm).toContainText(
        `${name} can no longer report on it. Sigo does not stop the agent, and its files stay there.`,
      );
      await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
    };
    await askToEnd();
    await captureProjectDesign(confirm, "web", "AssigneePicker", { state: "confirm-end" });
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "confirm-end" }, [
      "wide",
      "narrow",
    ]);
    await page.keyboard.press("Escape");
    await expect(properties).toContainText(name);
    await askToEnd();
    await confirm.getByRole("button", { name: "End work" }).click();
    await expect(properties).not.toContainText(name);
    await expect(guestProperties).not.toContainText(name);
    await expect(assignee).toBeVisible();
    await expect(page.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
    await expect(activity).toContainText("Claude Code was ended on Leen's MacBook by Leen");
    await start();
    await expect(properties).toContainText(name);
    await ask("Unassign", "confirm-unassign", "Unassign PAY-1?");
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(properties).toContainText(name);
    await ask("Unassign", "confirm-unassign", "Unassign PAY-1?");
    await confirm.getByRole("button", { name: "Unassign" }).click({ timeout: 5_000 });
    await expect(properties).not.toContainText(name);
    await expect(guestProperties).not.toContainText(name);
    await expect(properties).toContainText("Unassigned");
    await expect(page.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
    await expect(activity).toContainText(
      "Claude Code ended on Leen's MacBook because the Task was unassigned",
    );
    await start();
    await expect(properties).toContainText(name);
    await ask("Assign to Mei", "confirm-assign", "Assign PAY-1 to Mei?");
    await page.keyboard.press("Meta+Enter");
    await expect(properties).toContainText("Mei");
    await expect(properties).not.toContainText(name);
    await expect(guestProperties).not.toContainText(name);
    await expect(activity).toContainText(
      "Claude Code ended on Leen's MacBook because the Task went to Mei",
    );
    await captureProjectDesign(activity, "web", "TaskActivity", { state: "work" }, undefined, {
      includeTaskToast: true,
    });
    await page
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("button", { name: "Payments" })
      .click();
    await expect(row).not.toContainText(name);
    await row.getByRole("button", { name: "Assignee: Mei" }).click();
    await picker.getByRole("option", { name: "Assign to me" }).click();
    await expect(row.getByRole("button", { name: "Assignee: Leen" })).toBeVisible();
    await expect
      .poll(async () => {
        const ack = await client.query({ type: GET_TASK_CONTEXT_QUERY, payload: { taskId } });
        return taskContextSchema.parse(ack.result).task.assignee;
      })
      .toMatchObject({ accountId: owner.accountId });
    await start();
    await expect(row).toContainText(name);
    await client.mutate({
      type: CREATE_TASK_MUTATION,
      mutationId: crypto.randomUUID(),
      payload: { id: crypto.randomUUID(), title: "Check Safari" },
    });
    const checkboxes = page.locator('[data-slot="task-row"]').getByRole("checkbox");
    await checkboxes.first().click();
    await checkboxes.last().click();
    await page.keyboard.press("a");
    await page.getByRole("option", { name: "Assign to Mei" }).click();
    await expect(confirm).toHaveAccessibleName("Assign 2 Tasks to Mei?");
    await expect(confirm).toContainText(`This ends the work of ${name} for PAY-1.`);
    await captureProjectDesign(confirm, "web", "AssigneePicker", { state: "confirm-several" });
    await captureProjectDesign(page, "web", "DeskTaskList", { state: "bulk-confirm" });
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await page.keyboard.press("a");
    await page.getByRole("option", { name: "Assign to Mei" }).click();
    await confirm.getByRole("button", { name: "Assign to Mei" }).click();
    await expect(row.getByRole("button", { name: "Assignee: Mei" })).toBeVisible();
    const safari = page.locator('[data-slot="task-row"]', { hasText: "Check Safari" });
    await expect(safari.getByRole("button", { name: "Assignee: Mei" })).toBeVisible();
    await page.getByRole("button", { name: /^Undo/ }).click({ timeout: 5_000 });
    await expect(row.getByRole("button", { name: "Assignee: Leen" })).toBeVisible();
    await expect(safari.getByRole("button", { name: "Unassigned", exact: true })).toBeVisible();
    await expect(row).not.toContainText(name);
    await page.keyboard.press("Escape");
    const nextBoardWorkId = await start();
    await page.getByRole("radio", { name: "Kanban" }).click();
    await page.getByRole("button", { name: "Display", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Assignee", exact: true }).click();
    const board = page.getByRole("region", { name: "Task Kanban" });
    const mine = board.getByRole("region", { name: "You", exact: true });
    await expect(mine).toContainText(name);
    await dragTaskPointer(
      page,
      mine.getByRole("link", { name: taskName }),
      board.getByRole("region", { name: "Mei", exact: true }),
    );
    await page.mouse.up();
    await expect(confirm).toHaveAccessibleName("Assign PAY-1 to Mei?");
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(mine).toContainText(name);
    await dragTaskPointer(
      page,
      mine.getByRole("link", { name: taskName }),
      board.getByRole("region", { name: "Mei", exact: true }),
    );
    await page.mouse.up();
    await expect(confirm).toHaveAccessibleName("Assign PAY-1 to Mei?");
    await end(nextBoardWorkId, "canceled");
    await expect(confirm).toHaveCount(0);
    await expect(mine).not.toContainText(name);
  } finally {
    await fixture.dispose();
  }
});
