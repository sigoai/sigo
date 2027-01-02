import { expect, test, type Browser } from "@playwright/test";

import {
  CREATE_TASK_LABEL_MUTATION,
  CREATE_TASK_MUTATION,
  TASKS_COLLECTION,
  taskRowSchema,
  UPDATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { taskViewTab } from "./task-toolbar.ts";

async function verifyTaskLabels(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    for (const [id, name, description] of [
      ["bug", "Bug", "A defect in existing behavior."],
      ["checkout", "Checkout", "The cart, payment form, and the pay button."],
      ["safari", "Safari", "Issues specific to the browser."],
      ["refund", "Refund", "Money going back to a customer, in part or in full."],
    ]) {
      await fixture.client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_LABEL_MUTATION,
        payload: { id, name, description },
      });
    }
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_TASK_MUTATION,
      payload: {
        id: "checkout-task",
        title: "Fix Safari pay click",
        labelIds: ["bug", "checkout", "safari"],
      },
    });

    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const row = page.locator('[data-slot="task-row"]').filter({ hasText: "Fix Safari pay click" });
    const task = row.getByRole("link", { name: /Fix Safari pay click/ });
    const overflow = row.getByRole("button", { name: "+1" });
    await expect(row.getByRole("button", { name: "Bug", exact: true })).toBeVisible();
    await expect(row.getByRole("button", { name: "Checkout", exact: true })).toBeVisible();
    await expect(row.getByRole("button", { name: "Safari", exact: true })).toHaveCount(0);
    await overflow.hover();
    await expect(page.getByRole("list", { name: "Additional labels" })).toContainText("Safari");
    await task.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(overflow).toBeFocused();
    expect(await overflow.evaluate((button) => button.matches(":focus-visible"))).toBe(true);
    await expect(overflow).not.toHaveCSS("box-shadow", "none");
    await expect(page.getByRole("list", { name: "Additional labels" })).toContainText("Safari");
    await captureProjectDesign(page, platform, "DeskTaskList", {
      state: "labels-more-focus",
      tab: "tasks",
      width: "wide",
    });

    await task.focus();
    await page.keyboard.press("l");
    const picker = page.getByRole("dialog", { name: "Labels" });
    const field = picker.getByRole("combobox", { name: "Search or create a label" });
    const refund = picker.getByRole("option", { name: "Refund", exact: true });
    await expect(field).toBeFocused();
    await expect(refund).toHaveAttribute("aria-selected", "false");
    await expect
      .poll(() => refund.getAttribute("id"))
      .toBe(await field.getAttribute("aria-activedescendant"));
    await captureProjectDesign(page, platform, "DeskTaskList", {
      state: "label-picker",
      tab: "tasks",
      width: "wide",
    });
    await field.press("Enter");
    await expect(refund).toHaveAttribute("aria-selected", "true");
    await expect(row.getByRole("button", { name: "+2" })).toBeVisible();

    await field.fill("Refunds");
    await expect(picker.getByRole("option", { name: /Refund\s*Similar name/ })).toBeVisible();
    const create = picker.getByRole("option", { name: 'Create "Refunds"' });
    await expect(create).toBeVisible();
    await field.press("ArrowDown");
    await field.press("Enter");
    await expect(field).toHaveValue("");
    await expect(picker.getByRole("option", { name: "Refunds", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    const notice = page.locator('[data-slot="task-toast"]');
    await expect(notice).toHaveCount(0);
    await field.press("Escape");
    await expect(picker).not.toBeVisible();
    await expect(notice).toContainText("PAY-1 labels changed");
    await expect(notice.getByRole("button", { name: /^Undo/ })).toBeVisible();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { state: "labels-changed", tab: "tasks", width: "wide" },
      undefined,
      { includeTaskToast: true },
    );
    await row.getByRole("button", { name: "Bug", exact: true }).click();
    await expect(field).toBeFocused();
    await field.press("Escape");
    await task.click();
    const properties = page.getByRole("complementary", { name: "Properties" });
    await expect(properties.getByRole("button", { name: "Safari", exact: true })).toBeVisible();
    await expect(properties.getByRole("button", { name: "Refunds", exact: true })).toBeVisible();
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "labels" }, [
      "wide",
      "narrow",
    ]);
    await properties.getByRole("button", { name: "Change labels" }).click();
    await expect(field).toBeFocused();
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "label-picker" }, [
      "wide",
    ]);
    await field.press("Escape");
    await page.keyboard.press("l");
    await expect(field).toBeFocused();
    await field.press("Escape");

    const safari = picker.getByRole("option", { name: "Safari", exact: true });
    const refunds = picker.getByRole("option", { name: "Refunds", exact: true });
    const safariChip = properties.getByRole("button", { name: "Safari", exact: true });
    const refundsChip = properties.getByRole("button", { name: "Refunds", exact: true });
    await properties.getByRole("button", { name: "Change labels" }).click();
    await safari.click();
    await refunds.click();
    await field.press(projectMod + "+z");
    await expect(refunds).toHaveAttribute("aria-selected", "false");
    await field.press("Escape");
    await expect(notice).toContainText("PAY-1 labels changed");
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskDetail",
      { state: "labels-changed" },
      ["wide"],
      { includeTaskToast: true },
    );
    await page.keyboard.press(projectMod + "+z");
    await expect(safariChip).toBeVisible();
    await expect(refundsChip).toBeVisible();

    await properties.getByRole("button", { name: "Change labels" }).click();
    await safari.click();
    await refunds.click();
    await field.press("Escape");
    await expect(safariChip).toHaveCount(0);
    await expect
      .poll(async () => {
        const snapshot = await fixture.client.pull({ sinceSeq: 0 });
        if (snapshot.mode !== "snapshot") return undefined;
        const rows = snapshot.collections.find(({ collection }) => collection === TASKS_COLLECTION);
        return taskRowSchema
          .array()
          .parse(rows?.items)
          .find((item) => item.id === "checkout-task")?.labelIds;
      })
      .not.toContain("safari");
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: UPDATE_TASK_MUTATION,
      payload: { id: "checkout-task", addLabelIds: ["safari"] },
    });
    await expect(safariChip).toBeVisible();
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect(notice).toContainText("Could not undo");
    await expect(notice).toHaveAttribute("data-toast-kind", "info");
    await expect(notice).toContainText(
      "Leen changed labels on PAY-1 after you did. Nothing was changed.",
    );
    await expect(refundsChip).toHaveCount(0);
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskDetail",
      { state: "labels-undo-refused" },
      ["wide"],
      { includeTaskToast: true },
    );

    if (platform === "web") {
      const guest = await fixture.openGuest();
      await guest.getByRole("tab", { name: "Tasks", exact: true }).click();
      await guest.getByRole("link", { name: /Fix Safari pay click/ }).click();
      const guestProperties = guest.getByRole("complementary", { name: "Properties" });
      await expect(guestProperties.getByText("Checkout", { exact: true })).toBeVisible();
      await expect(guestProperties.getByRole("button", { name: "Change labels" })).toHaveCount(0);
      await guest.keyboard.press("l");
      await expect(guest.getByRole("dialog", { name: "Labels" })).toHaveCount(0);
      await captureProjectDesign(guest, platform, "DeskTaskDetail", { state: "guest-labels" }, [
        "wide",
        "narrow",
      ]);
    }
  } finally {
    await fixture.dispose();
  }
}

test("Task labels from the list and detail", async ({ browser }) => {
  test.setTimeout(90_000);
  await verifyTaskLabels(browser, "web");
});

async function verifyNewTaskLabels(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    for (const [id, name] of [
      ["accessibility", "Accessibility"],
      ["safari", "Safari"],
      ["checkout", "Checkout"],
      ["refund", "Refund"],
    ]) {
      await fixture.client.mutate({
        mutationId: crypto.randomUUID(),
        type: CREATE_TASK_LABEL_MUTATION,
        payload: { id, name },
      });
    }
    await fixture.client.mutate({
      mutationId: crypto.randomUUID(),
      type: CREATE_TASK_MUTATION,
      payload: {
        id: "similar-task",
        title: "Fix Safari pay button",
        labelIds: ["checkout", "safari"],
      },
    });
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).press("Enter");
    await expect(page.getByRole("link", { name: /Fix Safari pay button/ })).toBeVisible();
    const open = page.getByRole("button", { name: "New Task", exact: true });
    await open.press("Enter");
    const dialog = page.getByRole("dialog", { name: "New Task", exact: true });
    const title = dialog.getByRole("textbox", { name: "Title", exact: true });
    const labels = dialog.getByRole("group", { name: "Labels", exact: true });
    const change = labels.getByRole("button", { name: "Change labels" });
    const footer = dialog.getByRole("switch", { name: "Create more" });
    const blankHeight = (await labels.boundingBox())?.height;
    const blankFooter = (await footer.boundingBox())?.y;
    const suggestedSafari = labels.getByRole("button", { name: "Add suggested label Safari" });

    await title.fill("Plan Q1 vendor review");
    await captureProjectDesign(page, platform, "DeskNewTask", { state: "no-suggestions" }, [
      "wide",
      "narrow",
    ]);

    if (platform === "web") {
      await page.context().setOffline(true);
      await expect(page.locator('[data-slot="workspace-offline-status"]')).toBeVisible();
    }
    const requests: string[] = [];
    const captureRequest = (request: { url(): string }) => requests.push(request.url());
    page.on("request", captureRequest);
    await title.dispatchEvent("compositionstart");
    await title.fill("Fix Safari pay click");
    await expect(suggestedSafari).toHaveCount(0);
    await title.dispatchEvent("compositionend", { data: "click" });
    await expect(suggestedSafari).toBeVisible();
    expect((await labels.boundingBox())?.height).toBe(blankHeight);
    expect((await footer.boundingBox())?.y).toBe(blankFooter);
    page.off("request", captureRequest);
    if (platform === "web") {
      expect(requests).toEqual([]);
      await page.context().setOffline(false);
    }
    await captureProjectDesign(page, platform, "DeskNewTask", { state: "suggested" }, [
      "wide",
      "narrow",
    ]);

    await change.focus();
    await page.keyboard.press("l");
    const picker = page.getByRole("dialog", { name: "Labels", exact: true });
    const field = picker.getByRole("combobox");
    const safari = picker.getByRole("option", { name: "Safari", exact: true });
    await expect(field).toBeFocused();
    expect(await field.getAttribute("aria-activedescendant")).toBe(await safari.getAttribute("id"));
    const order = await picker.getByRole("option").allTextContents();
    await field.dispatchEvent("compositionstart");
    await field.press("Enter");
    await expect(safari).toHaveAttribute("aria-selected", "false");
    await field.dispatchEvent("compositionend");
    await field.press("Enter");
    await expect(safari).toHaveAttribute("aria-selected", "true");
    expect(await picker.getByRole("option").allTextContents()).toEqual(order);
    await captureProjectDesign(page, platform, "DeskNewTask", { state: "label-picker" }, [
      "wide",
      "narrow",
    ]);
    await field.press("Escape");
    await expect(field).toHaveCount(0);
    await labels.getByRole("button", { name: "Add suggested label Checkout" }).click();
    expect(await labels.getByRole("button").allTextContents()).toEqual(["", "Checkout", "Safari"]);

    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await open.click();
    await expect(dialog.getByText("Draft restored")).toBeVisible();
    await expect(labels.getByRole("button", { name: "Safari", exact: true })).toBeVisible();
    await footer.click();
    await dialog.getByRole("button", { name: /^Create Task/ }).click();
    await expect(dialog.getByRole("status")).toContainText("Created Fix Safari pay click");
    await expect(labels.getByRole("button", { name: "Safari", exact: true })).toHaveCount(0);
    await expect(title).toHaveValue("");

    await change.click();
    await expect(picker.getByText("Recent", { exact: true })).toBeVisible();
    expect(await picker.getByRole("option").allTextContents()).toEqual([
      "Checkout",
      "Safari",
      "Accessibility",
      "Refund",
    ]);
    await field.press("Escape");
    const observer = await fixture.openOwner();
    await observer.getByRole("tab", { name: "Tasks", exact: true }).click();
    const created = observer
      .locator('[data-slot="task-row"]')
      .filter({ hasText: "Fix Safari pay click" });
    await expect(created.getByRole("button", { name: "Checkout", exact: true })).toBeVisible();
    await expect(created.getByRole("button", { name: "Safari", exact: true })).toBeVisible();
  } finally {
    await fixture.dispose();
  }
}

test("New Task labels, drafts, and local suggestions", async ({ browser }) => {
  test.setTimeout(90_000);
  await verifyNewTaskLabels(browser, "web");
});

async function verifyLabelSearch(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const mutate = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    await mutate("taskLabelGroups.edit", {
      kind: "create",
      id: "type",
      name: "Type",
      selection: "one",
    });
    await mutate("taskLabelGroups.edit", {
      kind: "create",
      id: "area",
      name: "Area",
      selection: "many",
    });
    for (const [id, name, color, groupId] of [
      ["bug", "Bug", "label-red", "type"],
      ["bugs", "Bugs", "label-yellow"],
      ["checkout", "Checkout", "label-blue", "area"],
      ["repro", "Needs reproduction on a physical iPhone or iPad", "label-red"],
    ]) {
      await mutate(CREATE_TASK_LABEL_MUTATION, { id, name, color, groupId });
    }
    const pastTasks = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, index) => ({
        id: "past-" + String(index + from),
        title: "Completed payments item " + String(index + from),
        statusId: "status_accepted",
      }));
    await mutate("tasks.createMany", { tasks: pastTasks(1, 39) });
    await mutate(CREATE_TASK_MUTATION, {
      id: "a-safari",
      title: "Safari checkout fixes",
      labelIds: ["checkout", "bug"],
      statusId: "status_in_progress",
    });
    await mutate("tasks.createMany", { tasks: pastTasks(41, 45) });
    for (const [id, title, labelIds] of [
      ["open", "Apple Pay on web checkout", ["checkout", "bug"]],
      ["billing", "Billing incident", ["checkout", "bug"]],
      ["reproduce", "Retry payment on iPhone", ["repro", "bug"]],
      ["unlabeled", "Prepare release", []],
    ] as const) {
      await mutate(CREATE_TASK_MUTATION, {
        id,
        title,
        labelIds: [...labelIds],
        statusId: "status_planned",
      });
    }
    await mutate(CREATE_TASK_MUTATION, {
      id: "telegram",
      title: "Telegram \u673a\u5668\u4eba\u53d1\u9001\u56fe\u7247\u5931\u8d25",
      statusId: "status_accepted",
    });

    const page = await fixture.openMember();
    const openPalette = () => {
      const trigger = page.getByRole("button", { name: "Search", exact: true });
      return trigger.click();
    };
    const base = new URL(page.url());
    base.searchParams.delete("workspaces");
    base.searchParams.delete("tab");
    // Start outside a Workspace. The fixture opens Projects, which the bare URL would restore.
    await page.goto(new URL("/about.html", base).href);
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage))
        if (key.startsWith("sigo:last-location:")) localStorage.removeItem(key);
    });
    await page.goto(base.href);
    // The bare address leads to the only Workspace, and a palette opened before that is lost.
    await expect(page).toHaveURL(/[?&]workspaces=/);
    await openPalette();
    const palette = page.locator("[data-command-palette]");
    const search = palette.getByRole("combobox");
    await expect(search).toBeFocused({ timeout: 10_000 });
    await search.fill("bug");
    const labelRows = palette.locator('[data-kind="label"]');
    await expect(labelRows).toHaveCount(2);
    await expect(labelRows.first()).toContainText("BugPayments · Type4 open TasksLabel");
    await expect(labelRows.last()).toContainText("BugsPayments0 open TasksLabel");
    await captureProjectDesign(page, platform, "DeskPalette", { view: "labels-similar" });

    await search.fill("Type");
    // Other results can match "Type" as a subsequence. The label group itself is not searchable.
    await expect(labelRows.filter({ hasText: "Bug" })).toHaveCount(0);
    await search.fill("needs reproduction");
    const fullName = "Needs reproduction on a physical iPhone or iPad";
    await expect(labelRows.first()).toHaveAccessibleName(new RegExp(fullName));
    await expect(labelRows.first().locator('[data-slot="palette-title"]')).toHaveAttribute(
      "title",
      fullName,
    );
    await captureProjectDesign(page, platform, "DeskPalette", { view: "labels-long" });

    await search.fill("Stripe v2");
    await expect(palette.getByText("No results found", { exact: true })).toBeVisible();
    await captureProjectDesign(page, platform, "DeskPalette", { view: "labels-empty" });

    await search.fill("checkout");
    await expect(labelRows).toHaveCount(1);
    await expect(labelRows.first()).toContainText("CheckoutPayments · Area3 open TasksLabel");
    await expect(palette.getByRole("option", { name: /Safari checkout fixes/ })).toBeVisible();

    // The open Workspace supplies status names synchronously from its replica.
    await search.press("Escape");
    await search.press("Escape");
    const localTasks = new URL(fixture.workspaceUrl(base.href));
    localTasks.searchParams.set("tab", "tasks");
    await page.goto(localTasks.href);
    await expect(page.getByRole("link", { name: /Safari checkout fixes/ })).toBeVisible();
    await openPalette();
    await search.fill("checkout");
    await expect(labelRows).toHaveCount(1);
    await expect(labelRows.first()).toContainText("CheckoutPayments · Area3 open TasksLabel");
    await search.fill("Area");
    await expect(labelRows).toHaveCount(0);
    await search.fill("checkout");
    const taskRows = palette.locator('[data-kind="task"]');
    await expect(taskRows).toHaveCount(3);
    await expect(taskRows.nth(0)).toContainText(
      /PAY-40 Safari checkout fixes.*Payments · In progress/,
    );
    await expect(taskRows.nth(1)).toContainText(
      /PAY-46 Apple Pay on web checkout.*Payments · Todo/,
    );
    // Found by the label alone: last, and the row says which label.
    await expect(taskRows.nth(2)).toContainText(/PAY-47 Billing incident.*Checkout.*Payments/);
    await expect(taskRows.locator('[data-slot="palette-label"]')).toHaveText(["Checkout"]);
    await expect(
      taskRows.locator('[data-slot="palette-label"] [data-slot="task-label-dot"]'),
    ).toBeVisible();
    await search.fill("\u56fe\u7247 telegram");
    await expect(taskRows).toHaveCount(1);
    await expect(taskRows.first()).toContainText("Telegram");
    await search.fill("checkout");
    await expect(taskRows).toHaveCount(3);
    for (let step = 0; step < 4; step += 1) {
      if ((await labelRows.first().getAttribute("aria-selected")) === "true") break;
      await search.press("ArrowDown");
    }
    await expect(palette.getByText("Open filtered All tasks", { exact: true })).toBeVisible();
    await captureProjectDesign(page, platform, "DeskPalette", { view: "labels-mixed" });
    await search.press("Enter");

    await expect(page).toHaveURL(/[?&]taskLabel=checkout/);
    await expect(taskViewTab(page, "All tasks")).toHaveAttribute("aria-current", "page");
    const filter = page.getByRole("button", { name: "Labels any of Checkout" });
    await expect(filter).toBeVisible();
    await expect(page.getByText("Safari checkout fixes", { exact: true })).toBeVisible();
    await expect(page.getByText("Prepare release", { exact: true })).toHaveCount(0);
    await filter.click();
    const labelPicker = page.getByRole("dialog", { name: "Filter by label" });
    await expect(labelPicker.getByRole("option", { name: "No labels, 1 open Task" })).toBeVisible();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { state: "filter-any", tab: "tasks" },
      ["wide", "narrow"],
    );
    await page.keyboard.press("Escape");
    const task = page.getByRole("link", { name: /Safari checkout fixes/ });
    await task.click();
    await expect(page.getByRole("heading", { name: "Safari checkout fixes" })).toBeVisible();
    await page.goBack();
    await expect(filter).toBeVisible();
    await page.getByRole("button", { name: "Clear the Labels filter" }).click();
    await expect(page.getByText("Prepare release", { exact: true })).toBeVisible();
  } finally {
    await fixture.dispose();
  }
}

test("Command palette opens a filtered Task list from a label result", async ({ browser }) => {
  test.setTimeout(90_000);
  await verifyLabelSearch(browser, "web");
});
