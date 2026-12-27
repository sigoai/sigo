import { expect, test, type Browser } from "@playwright/test";

import {
  CREATE_TASK_MUTATION,
  CREATE_TASK_VIEW_MUTATION,
  DEFAULT_TASK_VIEW_DEFINITION,
} from "../../contexts/tasks/src/contract.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { openTaskFilter, taskViewTab } from "./task-toolbar.ts";

async function verifyTaskViews(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const mutate = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    await mutate("taskLabels.create", { id: "bug", name: "Bug", color: "label-red" });
    for (const [title, statusId, labelIds] of [
      ["Safari checkout fixes", "status_in_progress", ["bug"]],
      ["Reconcile failed payouts", "status_planned", ["bug"]],
      ["Refund flow for partial captures", "status_in_progress", []],
      ["Audit payout CSV export", "status_backlog", []],
    ] as const) {
      await mutate(CREATE_TASK_MUTATION, { id: crypto.randomUUID(), title, statusId, labelIds });
    }

    const page = await fixture.openMember();
    const peer = await fixture.openOwner();
    const guest = await fixture.openGuest();
    const list = new URL(page.url());
    list.searchParams.delete("tab");
    list.searchParams.delete("project");
    for (const each of [page, peer, guest]) await each.goto(list.href);
    const task = (of: typeof page, name: string) =>
      of.getByRole("link", { name: new RegExp(name) });
    const shot = (state: string, widths?: readonly ("wide" | "narrow")[]) =>
      captureProjectDesign(page, platform, "DeskTaskList", { tab: "tasks", state }, widths);

    // Built-in Views, and the address names the open one.
    await expect(taskViewTab(page, "All tasks")).toHaveAttribute("aria-current", "page");
    await taskViewTab(page, "Active").click();
    await expect(page).toHaveURL(/[?&]taskView=active/);
    await expect(task(page, "Audit payout CSV export")).toHaveCount(0);
    await page.getByRole("radio", { name: "Kanban" }).click();
    const board = page.getByRole("region", { name: "Task Kanban" });
    await expect(board.getByRole("region", { name: "In progress", exact: true })).toBeVisible();
    await expect(board.getByRole("region", { name: "Backlog", exact: true })).toHaveCount(0);

    // The layout of a View is remembered, and Reset gives the View back.
    await page.reload();
    await expect(page.getByRole("radio", { name: "Kanban" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.getByRole("button", { name: "Reset" }).click();
    await expect(page.getByRole("radio", { name: "List" })).toHaveAttribute("aria-checked", "true");

    // Filters on All tasks become a private View that nobody else gets.
    await taskViewTab(page, "All tasks").click();
    await openTaskFilter(page, "Labels");
    await page.getByRole("option", { name: /^Bug,/ }).click();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Save as View…" }).click();
    const form = page.getByRole("dialog", { name: "New View" });
    await expect(form.getByRole("textbox", { name: "Name" })).toBeFocused();
    await form.getByRole("textbox", { name: "Name" }).fill("Open bugs");
    await shot("view-new", ["wide"]);
    await form.getByRole("textbox", { name: "Name" }).press("Enter");
    await expect(taskViewTab(page, "Open bugs, only you")).toHaveAttribute("aria-current", "page");
    await expect(task(page, "Safari checkout fixes")).toBeVisible();
    await expect(task(page, "Refund flow")).toHaveCount(0);
    await mutate(CREATE_TASK_VIEW_MUTATION, {
      id: "launch",
      name: "Checkout launch",
      visibility: "workspace",
      definition: DEFAULT_TASK_VIEW_DEFINITION,
      sortKey: "V",
    });
    // The shared View that came later has arrived, so the private one would have too.
    await expect(taskViewTab(peer, "Checkout launch")).toBeVisible();
    await expect(taskViewTab(peer, "Open bugs, only you")).toHaveCount(0);
    await peer.reload();
    await expect(taskViewTab(peer, "Checkout launch")).toBeVisible();
    await expect(taskViewTab(peer, "Open bugs, only you")).toHaveCount(0);

    // Shared, it shows up for everyone; a Guest can open it but not change it.
    const actions = page.getByRole("button", { name: "Actions for Open bugs" });
    await actions.click();
    await shot("view-menu", ["wide"]);
    await page.getByRole("menuitem", { name: "Edit View…" }).click();
    const edit = page.getByRole("dialog", { name: "Edit View" });
    await edit.getByRole("radio", { name: /^Everyone in/ }).click();
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(taskViewTab(page, "Open bugs")).toBeVisible();
    await shot("view", ["wide", "narrow"]);
    await taskViewTab(guest, "Open bugs").click();
    await expect(task(guest, "Safari checkout fixes")).toBeVisible();
    await expect(task(guest, "Refund flow")).toHaveCount(0);
    await expect(guest.getByRole("button", { name: "Actions for Open bugs" })).toHaveCount(0);

    // Changes stay with the person who made them until they save them.
    await taskViewTab(peer, "Open bugs").click();
    await openTaskFilter(peer, "Status");
    await peer.getByRole("option", { name: /^In progress,/ }).click();
    await peer.keyboard.press("Escape");
    await expect(task(peer, "Reconcile failed payouts")).toHaveCount(0);
    await expect(task(page, "Reconcile failed payouts")).toBeVisible();
    await peer.getByRole("button", { name: "Save", exact: true }).click();
    await expect(task(page, "Reconcile failed payouts")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Status In progress" })).toBeVisible();
    await peer.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    await expect(task(page, "Reconcile failed payouts")).toBeVisible();
    await openTaskFilter(page, "Status");
    await page.getByRole("option", { name: /^In progress,/ }).click();
    await page.keyboard.press("Escape");
    await shot("view-changed", ["wide", "narrow"]);
    await page.getByRole("button", { name: "More ways to save" }).click();
    await page.getByRole("menuitem", { name: "Save as new View…" }).click();
    await expect(form.getByRole("textbox", { name: "Name" })).toBeFocused();
    await form.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Reset" }).click();

    // A deleted View leaves every screen that shows it, and Undo brings it back.
    await actions.click();
    await page.getByRole("menuitem", { name: "Delete View" }).click();
    await expect(guest.getByText("That View is not available")).toBeVisible();
    await expect(taskViewTab(guest, "All tasks")).toHaveAttribute("aria-current", "page");
    await page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    await expect(taskViewTab(page, "Open bugs")).toHaveAttribute("aria-current", "page");
    await expect(taskViewTab(guest, "Open bugs")).toBeVisible();

    // Back goes through the Views, and a Task returns to the one it was opened from.
    await taskViewTab(page, "Backlog").click();
    await expect(task(page, "Audit payout CSV export")).toBeVisible();
    await page.goBack();
    await expect(taskViewTab(page, "Open bugs")).toHaveAttribute("aria-current", "page");
    await task(page, "Safari checkout fixes").click();
    await expect(page.getByRole("heading", { name: "Safari checkout fixes" })).toBeVisible();
    await page.goBack();
    await expect(taskViewTab(page, "Open bugs")).toHaveAttribute("aria-current", "page");

    // In a narrow window the last Views are behind More, and never the open one.
    await page.setViewportSize({ width: 760, height: 800 });
    await expect(taskViewTab(page, "Open bugs")).toBeVisible();
    await taskViewTab(page, "More Views").click();
    await page
      .getByRole("menu", { name: "More Views" })
      .getByRole("menuitem", { name: "Checkout launch" })
      .click();
    await expect(taskViewTab(page, "Checkout launch")).toHaveAttribute("aria-current", "page");
    const row = await page.getByRole("navigation", { name: "Views" }).evaluate((nav) => {
      const own = nav.getBoundingClientRect();
      const shown = [...nav.querySelectorAll("button")].filter((each) => !each.closest("[inert]"));
      return shown.every((each) => each.getBoundingClientRect().right <= own.right + 1);
    });
    expect(row).toBe(true);
  } finally {
    await fixture.dispose();
  }
}

test("Views are saved, kept private, shared, changed and deleted", async ({ browser }) => {
  test.setTimeout(90_000);
  await verifyTaskViews(browser, "web");
});
