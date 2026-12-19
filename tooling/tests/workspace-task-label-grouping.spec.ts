import { expect, test, type Browser, type Page } from "@playwright/test";

import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

const groupingStates = ["wide", "narrow"] as const;

async function chooseGrouping(page: Page, name: string) {
  await page.getByRole("button", { name: "Display" }).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
}

async function verifyTaskLabelGrouping(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const mutate = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    await mutate("taskLabelGroups.edit", {
      kind: "starter",
      groupId: "type",
      labelIds: ["bug", "feature", "improvement"],
    });
    for (const [id, name, color] of [
      ["checkout", "Checkout", "label-blue"],
      ["copy", "Copy", "label-orange"],
      ["infra", "Infra", "label-violet"],
      ["payouts", "Payouts", "label-green"],
      ["refund", "Refund", "label-green"],
      ["safari", "Safari", "label-teal"],
      ["stripe", "Stripe v2", "label-gray"],
      ["repro", "Needs reproduction on a physical iPhone or iPad", "label-red"],
    ])
      await mutate("taskLabels.create", { id, name, color });

    const sampleTasks = [
      [
        "retry",
        "Retry webhook deliveries with backoff",
        "status_in_review",
        "urgent",
        ["improvement", "infra"],
      ],
      ["copy-task", "Update pricing copy", "status_changes_requested", "medium", ["copy"]],
      [
        "refund-task",
        "Refund flow for partial captures",
        "status_in_progress",
        "high",
        ["feature", "checkout", "payouts", "refund"],
      ],
      [
        "safari-task",
        "Safari checkout fixes",
        "status_in_progress",
        "high",
        ["bug", "checkout", "safari"],
      ],
      ["click-task", "Fix Safari pay click", "status_in_review", "high", ["bug", "safari"]],
      ["coupon", "Remove the legacy coupon table", "status_planned", "low", []],
      [
        "invoices",
        "Move invoices to the new PDF renderer",
        "status_in_progress",
        "high",
        ["infra"],
      ],
      ["reconcile", "Reconcile failed payouts", "status_planned", "medium", ["bug", "payouts"]],
      [
        "fallback",
        "Safari 16 Apple Pay sheet fallback",
        "status_planned",
        "medium",
        ["bug", "repro", "safari"],
      ],
      [
        "web-checkout",
        "Apple Pay on web checkout",
        "status_planned",
        "high",
        ["feature", "checkout"],
      ],
      ["saved", "Saved cards for returning customers", "status_backlog", "none", []],
      ["audit", "Audit payout CSV export", "status_backlog", "low", ["payouts", "stripe"]],
      ["done", "Completed payment audit", "status_accepted", "low", ["bug", "payouts"]],
      ["canceled", "Canceled payment audit", "status_canceled", "low", ["copy"]],
    ] as const;
    for (const [id, title, statusId, priority, labelIds] of sampleTasks) {
      await mutate("tasks.create", {
        id,
        title,
        statusId,
        priority,
        labelIds,
        ownerId: id === "saved" ? null : fixture.member.accountId,
        ...(id === "click-task" || id === "fallback" ? { parentTaskId: "safari-task" } : {}),
      });
    }

    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const list = page.getByRole("region", { name: "Task groups" });
    await expect(list.getByRole("link", { name: /^PAY-4 Safari checkout fixes,/ })).toBeVisible();
    await chooseGrouping(page, "Label");
    await expect(list.getByRole("heading", { name: /Bug\s*4/ })).toBeVisible();
    await expect(page.getByText("12 open", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: /Safari checkout fixes/ }).first()).toBeVisible();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "label-group" },
      groupingStates,
    );

    await page.getByRole("button", { name: "Display" }).click();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "label-display" },
      groupingStates,
    );
    await page.getByRole("menuitemradio", { name: "Type", exact: true }).click();
    await expect(list.getByRole("heading", { name: /No Type\s*5/ })).toBeVisible();
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "label-group-type" },
      groupingStates,
    );
    await expect(list.getByText("2 completed or canceled Tasks are hidden")).toBeVisible();
    await list.getByRole("button", { name: "Show completed" }).click();
    await expect(page.getByRole("link", { name: /Completed payment audit/ })).toBeVisible();
    await list.getByRole("button", { name: "Hide completed" }).click();

    await chooseGrouping(page, "Label");
    await page.getByRole("radio", { name: "Kanban" }).click();
    const board = page.getByRole("region", { name: "Task Kanban", exact: true });
    const column = (name: string) => board.getByRole("region", { name, exact: true });
    const card = (name: string, title: string) =>
      column(name).getByRole("article").filter({ hasText: title });
    await expect(card("Bug", "Reconcile failed payouts")).toBeVisible();
    await expect(
      card("Bug", "Reconcile failed payouts").getByText("Bug", { exact: true }),
    ).toHaveCount(0);
    await captureProjectDesign(
      page,
      platform,
      "DeskTaskList",
      { tab: "tasks", state: "label-board" },
      groupingStates,
    );
    const pin = await column("No labels").boundingBox();
    await column("Copy").scrollIntoViewIfNeeded();
    expect(await column("No labels").boundingBox()).toEqual(pin);
    await column("Bug").scrollIntoViewIfNeeded();

    async function drag(from: string, title: string, to: string, preview: string, state: string) {
      for (const width of process.env.SIGO_DESIGN_SHOTS ? groupingStates : (["wide"] as const)) {
        await page.setViewportSize({ width: width === "wide" ? 1440 : 1100, height: 900 });
        await dragAndUndo(from, title, to, preview, state, width);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
    }

    async function dragAndUndo(
      from: string,
      title: string,
      to: string,
      preview: string,
      state: string,
      width: "wide" | "narrow",
    ) {
      const source = card(from, title);
      const destination = column(to);
      await source.scrollIntoViewIfNeeded();
      const start = await source.getByRole("link").boundingBox();
      if (!start) throw new Error("Missing label card");
      const x = start.x + start.width / 2;
      const y = start.y + start.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 8, y, { steps: 4 });
      await destination.scrollIntoViewIfNeeded();
      const end = await destination.boundingBox();
      if (!end) throw new Error("Missing label drop target");
      await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 15 });
      try {
        await expect(
          destination.getByRole("status").getByText(preview, { exact: true }),
        ).toBeVisible();
        await captureProjectDesign(page, platform, "DeskTaskList", { tab: "tasks", state, width });
        await destination.scrollIntoViewIfNeeded();
        const restored = await destination.boundingBox();
        if (!restored) throw new Error("Missing label drop target after capture");
        await page.mouse.move(restored.x + restored.width / 2, restored.y + restored.height / 2, {
          steps: 8,
        });
        await expect(
          destination.getByRole("status").getByText(preview, { exact: true }),
        ).toBeVisible();
      } finally {
        await page.mouse.up();
      }
      await expect(card(to, title)).toBeVisible();
      await expect(card(from, title)).toHaveCount(0);
      const undo = page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ });
      await undo.click();
      await expect(card(from, title)).toBeVisible();
    }

    await drag(
      "Bug",
      "Reconcile failed payouts",
      "Improvement",
      "Swap Bug for Improvement",
      "label-board-drag",
    );
    await drag(
      "No labels",
      "Remove the legacy coupon table",
      "Bug",
      "Add Bug",
      "label-board-drag-on",
    );
    await drag("Copy", "Update pricing copy", "No labels", "Remove Copy", "label-board-drag-off");

    await expect(
      card("Feature", "Refund flow for partial captures").getByText("Refund", { exact: true }),
    ).toBeVisible();
    const refundCard = card("Checkout", "Refund flow for partial captures");
    await expect(refundCard.getByText("Checkout", { exact: true })).toHaveCount(0);

    await chooseGrouping(page, "Status");
    const statusCard = card("In progress", "Refund flow for partial captures");
    const labelButton = statusCard.getByRole("button", { name: "Checkout", exact: true });
    await labelButton.click();
    const picker = page.getByRole("dialog", { name: "Labels", exact: true });
    await expect(picker.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(labelButton).toBeFocused();
    const overflow = statusCard.getByRole("button", { name: "+1", exact: true });
    await expect(overflow).toBeVisible();
    await overflow.focus();
    await expect(page.getByRole("list", { name: "Additional labels" })).toHaveText("Refund");

    await page.getByRole("radio", { name: "List" }).click();
    const emptyRow = page.getByRole("link", { name: /Remove the legacy coupon table/ });
    const changeLabels = page
      .locator('[data-slot="task-row"]')
      .filter({ has: emptyRow })
      .getByRole("button", { name: "Change labels" });
    await changeLabels.click();
    await expect(picker.getByRole("combobox")).toBeFocused();
    await page.keyboard.press("Escape");

    await chooseGrouping(page, "Type");
    await page.reload();
    await expect(list.getByRole("heading", { name: /No Type/ })).toBeVisible();
    await mutate("taskLabelGroups.edit", { kind: "delete", id: "type" });
    await expect(page.getByRole("heading", { name: /In review/ }).first()).toBeVisible();

    const guest = await fixture.openGuest();
    await guest.getByRole("tab", { name: "Tasks", exact: true }).click();
    await chooseGrouping(guest, "Label");
    await guest.getByRole("radio", { name: "Kanban" }).click();
    await expect(guest.getByRole("region", { name: "No labels", exact: true })).toBeVisible();
    await expect(guest.locator('article[draggable="true"]')).toHaveCount(0);
    await expect(
      guest.getByRole("button", { name: /^Move .* to another label column$/ }),
    ).toHaveCount(0);
    await chooseGrouping(guest, "Status");
    const guestCard = guest
      .getByRole("article")
      .filter({ hasText: "Refund flow for partial captures" });
    await expect(guestCard.getByRole("button", { name: "+1" })).toHaveCount(0);
    const passiveOverflow = guestCard.getByText("+1", { exact: true });
    await expect(passiveOverflow).toBeVisible();
    await passiveOverflow.hover({ force: true });
    await expect(guest.getByRole("list", { name: "Additional labels" })).toHaveCount(0);
    await expect(guestCard.getByText("1 more: Refund")).toBeAttached();
  } finally {
    await fixture.dispose();
  }
}

test("groups Tasks by label and moves Kanban cards", async ({ browser }) => {
  test.setTimeout(120_000);
  await verifyTaskLabelGrouping(browser, "web");
});

test("groups Tasks by label and moves Kanban cards in Electron @desktop", async ({ browser }) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 for desktop E2E.");
  test.setTimeout(150_000);
  await verifyTaskLabelGrouping(browser, "desktop");
});
