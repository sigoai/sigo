import { expect, test, type Browser, type Locator } from "@playwright/test";
import axe from "axe-core";

import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  GET_TASK_CONTEXT_QUERY,
  createTaskResultSchema,
  taskContextSchema,
  type CreateTaskInput,
  type TaskRow,
} from "../../contexts/tasks/src/contract.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

async function createTask(fixture: ProjectAcceptance, input: Omit<CreateTaskInput, "id">) {
  const ack = await fixture.client.mutate({
    mutationId: crypto.randomUUID(),
    type: CREATE_TASK_MUTATION,
    payload: { id: crypto.randomUUID(), ...input },
  });
  return createTaskResultSchema.parse(ack.result).task;
}

async function readTask(fixture: ProjectAcceptance, task: TaskRow) {
  const ack = await fixture.client.query({
    type: GET_TASK_CONTEXT_QUERY,
    payload: { taskId: task.id },
  });
  return taskContextSchema.parse(ack.result).task;
}

async function verifySelection(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const first = await createTask(fixture, { title: "Check Apple Pay", priority: "medium" });
    const child = await createTask(fixture, {
      title: "Verify the payment sheet",
      priority: "low",
      parentTaskId: first.id,
    });
    const third = await createTask(fixture, {
      title: "Write release notes",
      statusId: "status_backlog",
    });
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const list = page.getByRole("region", { name: "Task groups" });
    const bar = page.getByRole("toolbar", { name: "Selected Tasks" });
    const notice = page.locator('[data-slot="task-toast"]');
    const firstLink = list.getByRole("link", { name: /Check Apple Pay,/ });
    const childLink = list.getByRole("link", { name: /Verify the payment sheet/ });
    const firstCheckbox = list.getByRole("checkbox", { name: `Select ${first.identifier}` });
    const childCheckbox = list.getByRole("checkbox", { name: `Select ${child.identifier}` });

    await firstLink.focus();
    const firstBefore = await firstLink.boundingBox();
    await page.keyboard.press("x");
    await expect(firstCheckbox).toBeChecked();
    expect((await firstLink.boundingBox())?.x).toBe(firstBefore?.x);
    await childLink.click({ modifiers: ["Shift"] });
    await expect(childCheckbox).toBeChecked();
    await expect(bar).toContainText("2 selected");
    await page.evaluate(axe.source);
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveClass(
        colorScheme === "dark" ? /(?:^| )dark(?: |$)/ : /^(?!.*\bdark\b)/,
      );
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const engine = Reflect.get(window, "axe") as typeof import("axe-core");
            return (await engine.run('[data-slot="task-bulk-bar"]')).violations;
          }),
        )
        .toEqual([]);
    }
    await captureProjectDesign(page, platform, "DeskTaskList", { tab: "tasks", state: "bulk" });

    await page.keyboard.press("p");
    const menu = page.getByRole("menu");
    await expect(menu).toHaveAttribute("data-side", "top");
    await menu.getByRole("menuitem", { name: "High", exact: true }).click();
    await expect(notice).toContainText("Priority changed on 2 Tasks");
    const barBounds = await bar.boundingBox();
    const noticeBounds = await notice.boundingBox();
    if (!noticeBounds || !barBounds)
      throw new Error("The Task toolbar and notice must be visible.");
    expect(noticeBounds.y + noticeBounds.height).toBeLessThan(barBounds.y);
    await expect.poll(async () => (await readTask(fixture, child)).priority).toBe("high");
    expect((await readTask(fixture, first)).priority).toBe("high");
    await page.keyboard.press(`${projectMod}+z`);
    await expect.poll(async () => (await readTask(fixture, first)).priority).toBe("medium");
    expect((await readTask(fixture, child)).priority).toBe("low");

    await page.keyboard.press("s");
    await page.getByRole("menuitem", { name: "In progress", exact: true }).click();
    await expect
      .poll(async () => (await readTask(fixture, first)).statusId)
      .toBe("status_in_progress");
    expect((await readTask(fixture, child)).statusId).toBe("status_in_progress");
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(async () => (await readTask(fixture, child)).statusId).toBe("status_planned");

    await page.keyboard.press("a");
    await page.getByRole("menuitem", { name: "Mei (you)", exact: true }).click();
    await expect
      .poll(async () => (await readTask(fixture, child)).ownerId)
      .toBe(fixture.member.accountId);
    expect((await readTask(fixture, first)).ownerId).toBe(fixture.member.accountId);
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect.poll(async () => (await readTask(fixture, first)).ownerId).toBeNull();
    expect((await readTask(fixture, child)).ownerId).toBeNull();

    await page.keyboard.press("Escape");
    await expect(bar).toHaveCount(0);
    await firstCheckbox.focus();
    await page.keyboard.press("Space");
    await expect(firstCheckbox).toBeChecked();
    await childCheckbox.focus();
    await page.keyboard.press("Space");
    await expect(childCheckbox).toBeChecked();
    await bar.getByRole("button", { name: "Delete", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(firstLink).toHaveCount(0);
    await expect(childLink).toHaveCount(0);
    await expect(notice).toContainText("2 Tasks deleted");
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect(firstLink).toBeVisible();
    await expect(childLink).toBeVisible();

    const thirdCheckbox = list.getByRole("checkbox", { name: `Select ${third.identifier}` });
    await thirdCheckbox.focus();
    await page.keyboard.press("Space");
    await expect(bar).toContainText("1 selected");
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: DELETE_TASK_MUTATION,
      payload: { id: third.id },
    });
    await expect(bar).toHaveCount(0);

    if (platform === "web") {
      const guest = await fixture.openGuest();
      await guest.getByRole("tab", { name: "Tasks", exact: true }).click();
      const guestList = guest.getByRole("region", { name: "Task groups" });
      await expect(guestList.getByRole("link", { name: /Check Apple Pay/ }).first()).toBeVisible();
      await expect(guestList.getByRole("checkbox")).toHaveCount(0);
      await guest.keyboard.press("x");
      await expect(guest.getByRole("toolbar", { name: "Selected Tasks" })).toHaveCount(0);
    }
  } finally {
    await fixture.dispose();
  }
}

test("bulk Task selection and Undo on the Web", async ({ browser }) => {
  await verifySelection(browser, "web");
});

test("bulk Task selection and Undo in Electron @desktop", async ({ browser }) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 to run Electron.");
  await verifySelection(browser, "desktop");
});

async function verifySelectionLabels(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  const activate = (button: Locator) =>
    platform === "desktop" ? button.press("Enter") : button.click();
  try {
    async function mutate(type: string, payload: unknown) {
      await fixture.client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    }
    for (const [id, name, selection] of [
      ["type", "Type", "one"],
      ["area", "Area", "many"],
    ]) {
      await mutate("taskLabelGroups.edit", { kind: "create", id, name, selection });
    }
    for (const [id, name, color, groupId, description] of [
      ["bug", "Bug", "label-red", "type", "Something that should work does not."],
      [
        "checkout",
        "Checkout",
        "label-blue",
        "area",
        "The cart, the payment form, and the pay button.",
      ],
      ["safari", "Safari", "label-teal"],
      ["feature", "Feature", "label-violet", "type"],
      ["payouts", "Payouts", "label-green", "area"],
      ["reproduction", "Needs reproduction on a physical iPhone or iPad", "label-red"],
      ["refund", "Refund", "label-green"],
      ["copy", "Copy", "label-orange"],
      ["tech-debt", "Tech debt", "label-gray"],
    ]) {
      await mutate("taskLabels.create", { id, name, color, groupId, description });
    }
    const originals = await Promise.all([
      createTask(fixture, {
        title: "Fix Safari pay click",
        statusId: "status_in_review",
        priority: "high",
        ownerId: fixture.member.accountId,
        labelIds: ["bug", "safari"],
      }),
      createTask(fixture, {
        title: "Safari checkout fixes",
        statusId: "status_in_progress",
        priority: "high",
        ownerId: fixture.member.accountId,
        labelIds: ["bug", "checkout", "safari"],
      }),
      createTask(fixture, {
        title: "Refund flow for partial captures",
        statusId: "status_in_progress",
        priority: "high",
        ownerId: fixture.owner.accountId,
        labelIds: ["feature", "checkout", "payouts", "refund"],
      }),
      createTask(fixture, {
        title: "Apple Pay on web checkout",
        priority: "high",
        ownerId: fixture.member.accountId,
        labelIds: ["feature", "checkout"],
      }),
      createTask(fixture, {
        title: "Safari 16 Apple Pay sheet fallback",
        priority: "medium",
        ownerId: fixture.member.accountId,
        labelIds: ["bug", "reproduction", "safari"],
      }),
      createTask(fixture, {
        title: "Reconcile failed payouts",
        priority: "medium",
        ownerId: fixture.member.accountId,
        labelIds: ["bug", "payouts"],
      }),
      createTask(fixture, {
        title: "Remove the legacy coupon table",
        priority: "low",
        ownerId: fixture.member.accountId,
      }),
      createTask(fixture, {
        title: "Saved cards for returning customers",
        statusId: "status_backlog",
      }),
    ]);
    const page = await fixture.openMember();
    await activate(page.getByRole("tab", { name: "Tasks", exact: true }));
    const list = page.getByRole("region", { name: "Task groups" });
    if (process.env.SIGO_DESIGN_SHOTS) {
      const sampleTask = list.getByRole("link", { name: /Remove the legacy coupon table/ });
      const singlePicker = page.getByRole("dialog", { name: "Labels", exact: true });
      const singleSearch = singlePicker.getByRole("combobox");
      await sampleTask.focus();
      await page.keyboard.press("l");
      for (const name of ["Tech debt", "Copy", "Payouts", "Bug", "Safari"]) {
        await singleSearch.fill(name);
        await singleSearch.press("Enter");
      }
      await singleSearch.press("Escape");
      const sampleNotice = page.locator('[data-slot="task-toast"]');
      await activate(sampleNotice.getByRole("button", { name: /^Undo/ }));
      await expect.poll(async () => (await readTask(fixture, originals[6])).labelIds).toEqual([]);
    }
    await list.getByRole("link", { name: /Fix Safari pay click/ }).focus();
    await page.keyboard.press("x");
    for (const task of originals.slice(1)) {
      const checkbox = list.getByRole("checkbox", { name: `Select ${task.identifier}` });
      await checkbox.press("Space");
      await expect(checkbox).toBeChecked();
    }
    const bar = page.getByRole("toolbar", { name: "Selected Tasks" });
    const trigger = bar.getByRole("button", { name: "Labels", exact: true });
    const notice = page.locator('[data-slot="task-toast"]');
    await page.keyboard.press("l");
    const picker = page.getByRole("dialog", { name: "Labels on 8 Tasks" });
    const search = picker.getByRole("combobox");
    const checkout = picker.getByRole("option", { name: /Checkout\s*, on 3 of 8 Tasks/ });
    const techDebt = picker.getByRole("option", { name: /Tech debt\s*, on 0 of 8 Tasks/ });
    await expect(checkout).toHaveAttribute("aria-checked", "mixed");
    await activate(techDebt);
    await search.press("ArrowDown");
    await expect(checkout).toHaveText(/Adds to 5.*3\/8/);
    await expect(notice).toHaveCount(0);
    for (const original of originals)
      expect((await readTask(fixture, original)).labelIds).toEqual(original.labelIds);

    await page.evaluate(axe.source);
    expect(
      await page.evaluate(async () => {
        const engine = Reflect.get(window, "axe") as typeof import("axe-core");
        return (await engine.run('[role="dialog"][aria-label="Labels on 8 Tasks"]')).violations;
      }),
    ).toEqual([]);
    if (platform === "web") await page.mouse.move(1, 1);
    await captureProjectDesign(picker, platform, "LabelPicker", { state: "selection" });
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "bulk-labels" },
      ["wide", "narrow"],
    );

    await search.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(notice).toContainText("Labels changed on 8 Tasks");
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "labels-changed-many" },
      ["wide", "narrow"],
      { includeTaskToast: true },
    );
    for (const original of originals) {
      await expect
        .poll(async () => (await readTask(fixture, original)).labelIds)
        .toEqual([...original.labelIds, "tech-debt"].sort());
    }
    await page.keyboard.press(`${projectMod}+z`);
    for (const original of originals) {
      await expect
        .poll(async () => (await readTask(fixture, original)).labelIds)
        .toEqual(original.labelIds);
    }

    await activate(trigger);
    await search.fill("Bug");
    await search.press("Enter");
    const allBug = picker.getByRole("option", { name: /Bug\s*, on 8 of 8 Tasks/ });
    await expect(allBug).toHaveAttribute("aria-checked", "true");
    await search.fill("Bug");
    await expect(allBug).toContainText("Removes from 8");
    await search.fill("Subscriptions");
    await search.press("Enter");
    await expect(
      picker.getByRole("option", { name: /Subscriptions\s*, on 8 of 8 Tasks/ }),
    ).toBeVisible();
    await search.press("Escape");
    await expect(notice).toContainText("Labels changed on 8 Tasks");
    for (const original of originals) {
      await expect.poll(async () => (await readTask(fixture, original)).labelIds).toContain("bug");
      expect((await readTask(fixture, original)).labelIds).not.toContain("feature");
    }
    await activate(notice.getByRole("button", { name: /^Undo/ }));
    for (const original of originals) {
      await expect
        .poll(async () => (await readTask(fixture, original)).labelIds)
        .toEqual(original.labelIds);
    }
    await activate(trigger);
    await search.fill("Subscriptions");
    await expect(
      picker.getByRole("option", { name: /Subscriptions\s*, on 0 of 8 Tasks/ }),
    ).toBeVisible();
    await search.press("Escape");
  } finally {
    await fixture.dispose();
  }
}

test("changes labels on selected Tasks and undoes once on the Web", async ({ browser }) => {
  if (process.env.SIGO_DESIGN_SHOTS) test.setTimeout(90_000);
  await verifySelectionLabels(browser, "web");
});

test("changes labels on selected Tasks and undoes once in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 to run Electron.");
  if (process.env.SIGO_DESIGN_SHOTS) test.setTimeout(90_000);
  await verifySelectionLabels(browser, "desktop");
});
