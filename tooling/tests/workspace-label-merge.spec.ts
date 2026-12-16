import { expect, test, type Browser } from "@playwright/test";

import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

async function verifyLabelMerge(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const mutate = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    await mutate("taskLabelGroups.edit", {
      kind: "starter",
      groupId: "type",
      labelIds: ["bug", "feature", "improvement"],
    });
    await mutate("taskLabels.create", { id: "bugs", name: "Bugs", color: "label-yellow" });
    await mutate("taskLabels.create", { id: "checkout", name: "Checkout", color: "label-blue" });
    await mutate("tasks.create", { id: "a", title: "Source only", labelIds: ["bugs"] });
    await mutate("tasks.create", { id: "b", title: "Target only", labelIds: ["bug"] });
    await mutate("tasks.create", { id: "ab", title: "Both labels", labelIds: ["bug", "bugs"] });
    for (const [labelId, count] of [
      ["bugs", 2],
      ["bug", 7],
    ] as const) {
      for (let index = 1; index <= count; index += 1) {
        await mutate("tasks.create", {
          id: `${labelId}-${index}`,
          title: `Payment regression ${labelId} ${index}`,
          labelIds: [labelId],
        });
      }
    }

    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await page.getByRole("link", { name: /Source only/ }).focus();
    await page.keyboard.press("l");
    await page.getByRole("button", { name: "Manage labels…" }).click();
    const settings = page.getByRole("dialog", { name: "Workspace settings: Payments" });
    const row = (name: string) => settings.getByRole("listitem", { name, exact: true });
    const notice = settings.locator('[data-slot="task-toast"]');

    await row("Bugs").getByRole("button", { name: "Actions for Bugs" }).click();
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText([
      "Rename",
      "Change color",
      "Move to group",
      "Merge into…",
      "Archive",
      "Delete",
    ]);
    await page.getByRole("menuitem", { name: "Merge into…" }).click();
    const picker = page.getByRole("dialog", { name: "Merge Bugs into" });
    const input = picker.getByRole("combobox");
    const suggested = picker.getByRole("option", { name: /^Bug, Type/ });
    await expect(input).toBeFocused();
    await expect(picker.getByText("Suggested", { exact: true })).toBeVisible();
    await expect(input).toHaveAttribute(
      "aria-activedescendant",
      (await suggested.getAttribute("id")) ?? "",
    );
    await expect(suggested).not.toHaveAttribute("aria-selected", /.+/);
    await expect(picker.getByRole("option", { name: "Bugs", exact: true })).toHaveCount(0);
    await expect(
      picker.getByText("4 Tasks with Bugs will show Bug.", { exact: true }),
    ).toBeVisible();
    await captureProjectDesign(page, platform, "DeskWorkspaceLabels", { state: "merge" });
    await captureProjectDesign(picker, platform, "LabelPicker", { state: "merge" });
    await input.press("Enter");
    await expect(picker).toBeHidden();
    await expect(row("Bugs")).toHaveCount(0);
    await expect(row("Bug").getByRole("link", { name: "12 Tasks with Bug" })).toBeVisible();
    await expect(notice).toContainText("Bugs merged into Bug");
    await expect(notice).toContainText("12 Tasks now show Bug.");
    await captureProjectDesign(
      page,
      platform,
      "DeskWorkspaceLabels",
      { state: "merged" },
      undefined,
      { includeTaskToast: true },
    );
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect(row("Bugs").getByRole("link", { name: "4 Tasks with Bugs" })).toBeVisible();

    await row("Bugs").getByRole("button", { name: "Bugs", exact: true }).click();
    await settings.getByRole("textbox", { name: "Name", exact: true }).fill("bug");
    await expect(settings.getByRole("alert")).toHaveText("Bug already exists.");
    await captureProjectDesign(page, platform, "DeskWorkspaceLabels", { state: "name-taken" });
    await settings.getByRole("button", { name: "Merge into Bug" }).click();
    await expect(row("Bugs")).toHaveCount(0);
    await expect(notice).toContainText("Bugs merged into Bug");
    await expect
      .poll(async () => {
        const snapshot = await fixture.client.pull({ sinceSeq: 0 });
        return snapshot.mode === "snapshot"
          ? snapshot.collections?.find(({ collection }) => collection === "task_labels")?.items
          : undefined;
      })
      .toContainEqual(expect.objectContaining({ id: "bugs", mergedIntoId: "bug" }));
    await mutate("taskLabels.create", { id: "reused", name: "Bugs" });
    await expect(row("Bugs")).toBeVisible();
    await notice.getByRole("button", { name: /^Undo/ }).click();
    await expect(notice).toContainText("Could not undo");
    await expect(notice).toContainText("Another label is named Bugs now. Nothing was changed.");
    await captureProjectDesign(
      page,
      platform,
      "DeskWorkspaceLabels",
      { state: "undo-refused" },
      undefined,
      { includeTaskToast: true },
    );
    await row("Bug").getByRole("link", { name: "12 Tasks with Bug" }).click();
    await expect(settings).toBeHidden();
    const sourceTask = page.getByRole("link", { name: /Source only/ });
    await expect(sourceTask).toBeVisible();
    const taskRow = page.locator('[data-slot="task-row"]').filter({ has: sourceTask });
    await expect(taskRow.getByRole("button", { name: "Bug", exact: true })).toBeVisible();
    await sourceTask.focus();
    await page.keyboard.press("l");
    const assignmentPicker = page.getByRole("dialog", { name: "Labels" });
    await expect(assignmentPicker.getByRole("option", { name: /^Bug, Type/ })).toBeVisible();
    await expect(assignmentPicker.getByRole("option", { name: "Bugs", exact: true })).toBeVisible();
  } finally {
    await fixture.dispose();
  }
}

test("merges Task labels and guards Undo in Workspace settings", async ({ browser }) => {
  test.setTimeout(90_000);
  await verifyLabelMerge(browser, "web");
});

test("merges Task labels and guards Undo in Workspace settings in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Set SIGO_TEST_DESKTOP=1 for desktop E2E.");
  test.setTimeout(120_000);
  await verifyLabelMerge(browser, "desktop");
});
