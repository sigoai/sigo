import { expect, test, type Browser, type ElectronApplication, type Page } from "@playwright/test";

import {
  CREATE_TASK_MUTATION,
  createTaskResultSchema,
  MOVE_TASK_MUTATION,
  TASKS_COLLECTION,
  taskRowSchema,
  UPDATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { CREATE_PROJECT_MUTATION } from "../../contexts/workspaces/src/contract.ts";
import { nativeKey } from "./desktop-keyboard.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

test.describe.configure({ timeout: 90_000 });

const title = "Fix Safari checkout";
const second = "Capture payment";
const first = "Check fees";
const destination = "Reconcile payouts";
const third = "Confirm receipt";
const widths = ["wide", "narrow"] as const;

async function setup(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const { client } = fixture;
    const oldProject = crypto.randomUUID();
    const newProject = crypto.randomUUID();
    for (const [id, name] of [
      [oldProject, "Checkout"],
      [newProject, "Instant payouts"],
    ]) {
      await client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_PROJECT_MUTATION,
        payload: { id, name },
      });
    }
    const parentTaskId = crypto.randomUUID();
    const firstId = crypto.randomUUID();
    const secondId = crypto.randomUUID();
    const thirdId = crypto.randomUUID();
    const leafId = crypto.randomUUID();
    const destinationId = crypto.randomUUID();
    for (const payload of [
      { id: parentTaskId, title, projectId: oldProject },
      { id: firstId, title: first, parentTaskId },
      { id: secondId, title: second, parentTaskId },
      { id: thirdId, title: third, parentTaskId },
      { id: leafId, title: "Confirm balance", parentTaskId: firstId },
      { id: destinationId, title: destination, projectId: newProject },
    ]) {
      const response = await client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_MUTATION,
        payload,
      });
      expect(response, JSON.stringify(response)).toHaveProperty("result");
      createTaskResultSchema.parse(response.result);
    }
    return { ...fixture, firstId, secondId, thirdId, parentTaskId, destinationId };
  } catch (error) {
    await fixture.dispose();
    throw error;
  }
}

function section(page: Page) {
  return page.getByRole("region", { name: "Sub-tasks" });
}

function row(page: Page, name: string) {
  return section(page)
    .locator('[data-slot="sub-task-row"]')
    .filter({ has: page.getByRole("button", { name, exact: true }) });
}

function dragHandle(page: Page, name: string) {
  return row(page, name).locator('[data-slot="sub-task-drag-handle"]');
}

async function openTask(page: Page, name: string) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

async function expectOrder(page: Page, expected: readonly string[]) {
  await expect(
    section(page)
      .locator('[data-slot="sub-task-row"] button[title]')
      .filter({
        hasText: new RegExp([first, second, third, "Confirm balance"].join("|")),
      }),
  ).toHaveText(expected);
}

function toast(page: Page) {
  return page.locator('[data-slot="task-toast"]');
}

async function capture(page: Page, platform: ProjectPlatform, state: string) {
  await captureProjectDesign(page, platform, "DeskTaskDetail", { state }, widths, {
    includeTaskToast: true,
  });
}

async function openCommands(page: Page, desktop?: ElectronApplication) {
  const palette = page.getByRole("dialog", { name: "Command palette" });
  if (desktop) {
    await nativeKey(desktop, "P", [process.platform === "darwin" ? "meta" : "control", "shift"]);
  } else {
    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    await palette.getByRole("combobox").fill("Search Commands");
    await palette.getByRole("option", { name: /^Search Commands/ }).click();
  }
  await expect(palette.getByPlaceholder("Search Commands")).toBeVisible();
  return palette;
}

async function verifyTaskParentPicker(browser: Browser, platform: ProjectPlatform) {
  const fixture = await setup(browser, platform);
  try {
    const page = await fixture.openMember();
    await openTask(page, title);
    await page.keyboard.press("Shift+P");
    const picker = page.getByRole("dialog", { name: "Sub-task of..." });
    await expect(picker).toBeVisible({ timeout: 3000 });
    await expect(picker.getByText(first, { exact: true })).toHaveCount(0);
    await expect(picker.getByText("Confirm balance", { exact: true })).toHaveCount(0);
    await expect(picker.getByText(title, { exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");

    await row(page, first).getByRole("button", { name: first, exact: true }).click();
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Mark as" }).hover();
    await page.getByRole("menuitem", { name: "Sub-task of..." }).click();
    await expect(picker).toBeVisible();
    await capture(page, platform, "parent-picker");
    await picker.getByRole("combobox").fill("payouts");
    await picker.getByRole("option", { name: new RegExp(destination) }).click();
    await expect(toast(page)).toContainText("PAY-2 and 1 sub-task moved to Instant payouts");
    await expect(toast(page)).toContainText("PAY-2 is now a sub-task of PAY-6.");
    await capture(page, platform, "moved-project");
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: UPDATE_TASK_MUTATION,
      payload: { id: fixture.firstId, priority: "high" },
    });
    await expect(page.getByRole("button", { name: "Priority: High" })).toBeVisible();
    await toast(page).getByRole("button", { name: /Undo/ }).click();
    await expect(page.getByRole("button", { name: `Sub-task of PAY-1 ${title}` })).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Properties" })).toContainText("Checkout");
    await expect(page.getByRole("button", { name: "Priority: High" })).toBeVisible();

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Mark as" }).hover();
    await page.getByRole("menuitem", { name: "Remove parent" }).click();
    await expect(toast(page)).toContainText("PAY-2 is now a top-level Task");
    await expect(page.getByRole("button", { name: "Project: Checkout" })).toBeVisible();
    await toast(page).getByRole("button", { name: /Undo/ }).click();
    await expect(page.getByRole("button", { name: `Sub-task of PAY-1 ${title}` })).toBeVisible();

    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Mark as" }).hover();
    await page.getByRole("menuitem", { name: "Parent of..." }).click();
    const childPicker = page.getByRole("dialog", { name: "Parent of..." });
    await expect(childPicker.getByRole("option", { name: /^PAY-1(?:\s|$)/ })).toHaveCount(0);
    await childPicker.getByRole("option", { name: new RegExp(third) }).click();
    await expect(section(page).getByRole("button", { name: third, exact: true })).toBeVisible();
    await toast(page).getByRole("button", { name: /Undo/ }).click();
    await expect(section(page).getByRole("button", { name: third, exact: true })).toHaveCount(0);

    const palette = await openCommands(page, fixture.desktopApp);
    await palette.getByRole("combobox").fill("Sub-task of");
    await palette.getByRole("option", { name: /Sub-task of/ }).click();
    await expect(picker).toBeVisible();
    await expect(palette).toHaveCount(0);
    await page.keyboard.press("Escape");

    await fixture.demoteMember();
    await page.reload();
    await expect(page.getByRole("heading", { name: first, level: 1 })).toBeVisible();
    await expect(section(page).locator('[data-slot="sub-task-drag-handle"]')).toHaveCount(0);
    await page.keyboard.press("Shift+P");
    await expect(picker).toHaveCount(0);
    await page.getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole("menuitem", { name: "Mark as" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await openCommands(page, fixture.desktopApp);
    await palette.getByRole("combobox").fill("Sub-task of");
    await expect(palette.getByRole("option", { name: /Sub-task of/ })).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
}

async function verifyReordering(browser: Browser, platform: ProjectPlatform) {
  const fixture = await setup(browser, platform);
  try {
    const page = await fixture.openMember();
    await openTask(page, title);
    await expectOrder(page, [first, second, third]);
    const readThirdTask = async () => {
      const snapshot = await fixture.client.pull({ sinceSeq: 0 });
      if (snapshot.mode !== "snapshot") throw new Error("Expected Task snapshot");
      const tasks = taskRowSchema
        .array()
        .parse(
          snapshot.collections?.find(({ collection }) => collection === TASKS_COLLECTION)?.items,
        );
      const task = tasks.find(({ id }) => id === fixture.thirdId);
      if (!task) throw new Error("Expected third sub-task");
      return task;
    };
    const initial = await readThirdTask();
    const firstButton = row(page, first).getByRole("button", { name: first, exact: true });
    await firstButton.focus();
    await page.keyboard.press("Alt+ArrowDown");
    await expectOrder(page, [second, first, third]);
    await expect(firstButton).toBeFocused();
    await expect(section(page).getByRole("status")).toHaveText(
      `${first} moved to position 2 of 3.`,
    );
    await page.keyboard.press("Alt+ArrowUp");
    await expectOrder(page, [first, second, third]);
    await expect(firstButton).toBeFocused();
    await expect(section(page).getByRole("status")).toHaveText(
      `${first} moved to position 1 of 3.`,
    );

    const handle = dragHandle(page, third);
    await handle.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expectOrder(page, [first, third, second]);
    await expect(handle).toBeFocused();
    await toast(page).getByRole("button", { name: /Undo/ }).click();
    await expectOrder(page, [first, second, third]);

    await handle.focus();
    await page.keyboard.press("Space");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Escape");
    await expectOrder(page, [first, second, third]);

    const dragTo = async (targetName: string) => {
      const source = await handle.boundingBox();
      const target = row(page, targetName);
      const bounds = await target.boundingBox();
      if (!source || !bounds) throw new Error("Expected visible drag rows");
      await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
      await page.mouse.down();
      await page.mouse.move(bounds.x + source.width / 2, bounds.y + bounds.height / 2, {
        steps: 12,
      });
    };
    await dragTo(first);
    await expect(row(page, first)).toHaveAttribute("data-drop-position", "before");
    await capture(page, platform, "drag-order");
    await page.mouse.up();
    await expectOrder(page, [third, first, second]);
    await expect
      .poll(async () => (await readThirdTask()).subTaskOrderKey)
      .not.toBe(initial.subTaskOrderKey);
    const reordered = await readThirdTask();
    expect(reordered.manualOrderKey).toBe(initial.manualOrderKey);
    expect(reordered.parentTaskId).toBe(initial.parentTaskId);
    await toast(page).getByRole("button", { name: /Undo/ }).click();
    await expectOrder(page, [first, second, third]);

    await row(page, first).getByRole("button", { name: "Expand Check fees" }).click();
    await expectOrder(page, [first, "Confirm balance", second, third]);
    await dragTo("Confirm balance");
    await page.mouse.up();
    await expectOrder(page, [first, "Confirm balance", second, third]);
  } finally {
    await fixture.dispose();
  }
}

async function selectParent(page: Page, name: string) {
  await page.keyboard.press("Shift+P");
  await page
    .getByRole("dialog", { name: "Sub-task of..." })
    .getByRole("option", { name: new RegExp(name) })
    .click();
}

async function verifyMoveConflicts(browser: Browser, platform: ProjectPlatform) {
  const fixture = await setup(browser, platform);
  try {
    const { client } = fixture;
    const member = await fixture.openMember();
    await openTask(member, title);
    await row(member, first).getByRole("button", { name: first, exact: true }).click();
    await selectParent(member, destination);
    await expect(
      member.getByRole("button", { name: `Sub-task of PAY-6 ${destination}` }),
    ).toBeVisible();
    const owner = await fixture.openOwner();
    await openTask(owner, destination);
    await expect(row(owner, first)).toBeVisible(); // The first move reached another replica.

    await member.context().setOffline(true);
    const offline = member.locator('[data-slot="workspace-offline-status"]');
    await expect(offline).toContainText("Offline");
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: MOVE_TASK_MUTATION,
      payload: { ids: [fixture.firstId], parentTaskId: fixture.secondId },
    });
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: UPDATE_TASK_MUTATION,
      payload: { id: fixture.firstId, priority: "urgent" },
    });
    await expect(row(owner, first)).toHaveCount(0);
    await member.keyboard.press(`${projectMod}+z`);
    await expect(offline).toContainText("1 change pending");
    await member.context().setOffline(false);
    await expect(toast(member)).toContainText("Could not undo", { timeout: 15_000 });
    await expect(toast(member)).toContainText(
      "A Task changed position or Project after this move.",
    );
    await expect(toast(member).getByRole("button", { name: /Undo/ })).toHaveCount(0);
    await expect(member.getByRole("button", { name: `Sub-task of PAY-3 ${second}` })).toBeVisible();
    await expect(member.getByRole("button", { name: "Priority: Urgent" })).toBeVisible();
    await capture(member, platform, "undo-conflict");

    // The offline replica still allows this choice, but a concurrent parent move makes it cyclic.
    await member.context().setOffline(true);
    await expect(offline).toContainText("Offline");
    await client.mutate({
      mutationId: crypto.randomUUID(),
      type: MOVE_TASK_MUTATION,
      payload: { ids: [fixture.thirdId], parentTaskId: fixture.firstId },
    });
    await selectParent(member, third);
    await expect(member.getByRole("button", { name: `Sub-task of PAY-4 ${third}` })).toBeVisible();
    await member.context().setOffline(false);
    await expect(toast(member)).toContainText("Task moved back", { timeout: 15_000 });
    await expect(toast(member)).toContainText("Task parent would create a cycle.");
    await expect(toast(member).getByRole("button", { name: /Undo/ })).toHaveCount(0);
    await expect(member.getByRole("button", { name: `Sub-task of PAY-3 ${second}` })).toBeVisible();
    await expect(row(member, third)).toBeVisible();
    await member.reload();
    await expect(member.getByRole("button", { name: `Sub-task of PAY-3 ${second}` })).toBeVisible();
    await expect(row(member, third)).toBeVisible();
  } finally {
    await fixture.dispose();
  }
}

function requireDesktop() {
  test.skip(!process.env.SIGO_TEST_DESKTOP, "Set SIGO_TEST_DESKTOP=1 for Electron");
}

test("Task parent picker, cross-Project feedback, and Undo", async ({ browser }) => {
  await verifyTaskParentPicker(browser, "web");
});

test("Task parent picker, cross-Project feedback, and Undo @desktop", async ({ browser }) => {
  requireDesktop();
  await verifyTaskParentPicker(browser, "desktop");
});

test("Task sibling drag reorder with keyboard focus", async ({ browser }) => {
  await verifyReordering(browser, "web");
});

test("Task sibling drag reorder with keyboard focus @desktop", async ({ browser }) => {
  requireDesktop();
  await verifyReordering(browser, "desktop");
});

test("Task move and guarded Undo reconcile after reconnect", async ({ browser }) => {
  await verifyMoveConflicts(browser, "web");
});

test("Task move and guarded Undo reconcile after reconnect @desktop", async ({ browser }) => {
  requireDesktop();
  await verifyMoveConflicts(browser, "desktop");
});
