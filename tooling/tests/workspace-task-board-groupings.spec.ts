import { expect, test, type Browser, type Page } from "@playwright/test";

import {
  CREATE_TASK_MUTATION,
  CREATE_TASK_LABEL_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { CREATE_PROJECT_MUTATION } from "../../contexts/workspaces/src/contract.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { dragTaskPointer } from "./task-pointer-drag.ts";
import { workspacePageRow } from "./web-shell-page.ts";

async function selectColumns(page: Page, name: string) {
  await page.getByRole("button", { name: "Display", exact: true }).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
}

async function verifyGroupings(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const mutate = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    const payments = crypto.randomUUID();
    const closed = crypto.randomUUID();
    await mutate(CREATE_PROJECT_MUTATION, {
      id: payments,
      name: "Payments v2",
      status: "planned",
      icon: "card",
    });
    await mutate(CREATE_PROJECT_MUTATION, {
      id: closed,
      name: "Apple Pay",
      status: "completed",
      icon: "card",
    });
    await mutate(CREATE_TASK_LABEL_MUTATION, { id: "bug", name: "Bug" });
    await mutate(CREATE_TASK_LABEL_MUTATION, { id: "improvement", name: "Improvement" });
    const id = crypto.randomUUID();
    const title = "Fix Safari pay click";
    await mutate(CREATE_TASK_MUTATION, {
      id,
      title,
      priority: "high",
      assignee: { kind: "member", accountId: fixture.member.accountId },
      projectId: payments,
      labelIds: ["bug"],
    });
    const page = await fixture.openMember();
    await workspacePageRow(page, "Tasks").click();
    await page.getByRole("radio", { name: "Kanban" }).click();
    const board = page.getByRole("region", { name: "Task Kanban" });
    const column = (name: string) => board.getByRole("region", { name, exact: true });
    const card = (name: string) => column(name).getByRole("link", { name: new RegExp(title) });
    const undo = () =>
      page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    async function move(from: string, to: string, preview: string) {
      await dragTaskPointer(page, card(from), column(to));
      await expect(column(to).getByText(preview, { exact: true })).toBeVisible();
      await page.mouse.up();
      await expect(card(to)).toBeVisible();
    }

    await selectColumns(page, "Priority");
    await move("High", "Urgent", "Priority \u2192 Urgent");
    await undo();
    await expect(card("High")).toBeVisible();
    await move("High", "No priority", "Priority \u2192 No priority");
    await undo();
    await page.getByRole("button", { name: "Display", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Show empty columns" }).click();
    await expect(column("Urgent")).toHaveCount(0);
    await page.getByRole("button", { name: "Display", exact: true }).click();
    await page.getByRole("menuitemcheckbox", { name: "Show empty columns" }).click();
    await expect(column("Urgent")).toBeVisible();

    await selectColumns(page, "Assignee");
    expect(
      await board
        .getByRole("region")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))),
    ).toEqual(["You", "Leen", "Unassigned"]);
    await expect(
      column("You")
        .getByRole("article")
        .getByRole("img", { name: /^Assignee:/ }),
    ).toHaveCount(0);
    await move("You", "Leen", "Assignee \u2192 Leen");
    await move("Leen", "Unassigned", "Assignee \u2192 Unassigned");
    await undo();
    await expect(card("Leen")).toBeVisible();

    await selectColumns(page, "Project");
    await dragTaskPointer(page, card("Payments v2"), column("Apple Pay"));
    await expect(
      column("Apple Pay").getByText("Project is Completed", { exact: true }),
    ).toBeVisible();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "drag-denied", width: "wide" },
      undefined,
      { includeTaskToast: true },
    );
    await page.mouse.up();
    await expect(card("Payments v2")).toBeVisible();
    await move("Payments v2", "No project", "Project \u2192 No project");
    await move("No project", "Payments v2", "Project \u2192 Payments v2");

    await selectColumns(page, "Label");
    await move("Bug", "Improvement", "Swap Bug for Improvement");
    await expect(card("Bug")).toHaveCount(0);
    await move("Improvement", "No labels", "Remove Improvement");
    await move("No labels", "Bug", "Add Bug");
    await undo();
    await expect(card("No labels")).toBeVisible();
    await expect(card("Bug")).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
}

test("Kanban grouped property drag, denied target and Undo", async ({ browser }) => {
  test.setTimeout(180_000);
  await verifyGroupings(browser, "web");
});
