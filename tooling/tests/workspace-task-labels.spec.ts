import { expect, test, type Browser } from "@playwright/test";

import {
  CREATE_TASK_LABEL_MUTATION,
  CREATE_TASK_MUTATION,
  UPDATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectPlatform,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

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

test("Task labels from the list and detail in Electron @desktop", async ({ browser }) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires an Electron graphical session.");
  test.setTimeout(120_000);
  await verifyTaskLabels(browser, "desktop");
});
