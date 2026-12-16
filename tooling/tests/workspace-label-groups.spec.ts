import { expect, test, type Browser } from "@playwright/test";

import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

test.use({ actionTimeout: 10_000 });

async function verifyLabelGroups(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    await fixture.client.mutate({
      type: "tasks.create",
      payload: { id: "group-task", title: "Verify payments" },
      mutationId: crypto.randomUUID(),
    });
    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    const task = page.getByRole("link", { name: /Verify payments/ });
    const picker = page.getByRole("dialog", { name: "Labels", exact: true });
    const search = picker.getByRole("combobox");
    const settings = page.getByRole("dialog", { name: "Workspace settings: Payments" });
    const capture = (state: string) =>
      captureProjectDesign(page, platform, "DeskWorkspaceLabels", { state });
    const openPicker = async () => {
      await task.focus();
      await page.keyboard.press("l");
      await expect(search).toBeFocused();
    };

    await openPicker();
    await expect(picker.getByRole("button", { name: "Add starter labels" })).toBeVisible();
    await captureProjectDesign(picker, platform, "LabelPicker", { state: "empty" });
    await picker.getByRole("button", { name: "Manage labels…" }).click();
    await expect(settings.getByRole("button", { name: "Add starter labels" })).toBeVisible();
    await capture("empty");
    await settings.getByRole("button", { name: "Close Workspace settings" }).click();
    await openPicker();
    await picker.getByRole("button", { name: "Add starter labels" }).click();
    await search.fill("Type");
    const bug = picker.getByRole("option", { name: /^Bug, Type/ });
    const feature = picker.getByRole("option", { name: /^Feature, Type/ });
    await expect(bug).toBeVisible();
    await search.press("Enter");
    await expect(bug).toHaveAttribute("aria-selected", "true");
    await captureProjectDesign(picker, platform, "LabelPicker", { state: "groups" });
    await search.fill("type");
    await search.press("ArrowDown");
    await search.press("ArrowDown");
    await expect(picker.getByRole("option", { name: /^Improvement, Type/ })).toContainText(
      "Replaces Bug",
    );
    await captureProjectDesign(picker, platform, "LabelPicker", { state: "search-group" });
    await search.fill("Feature");
    await expect(feature).toContainText("Replaces Bug");
    await search.press("Enter");
    await expect(feature).toHaveAttribute("aria-selected", "true");
    await expect(bug).toHaveAttribute("aria-selected", "false");

    await picker.getByRole("button", { name: "Manage labels…" }).click();
    await expect(settings.getByRole("heading", { name: "Type", exact: true })).toBeVisible();
    await settings.getByRole("button", { name: "New group" }).click();
    await capture("new-group");
    await settings.getByRole("textbox", { name: "Group name" }).fill("Area");
    await settings.getByRole("radio", { name: "Several per Task" }).click();
    await settings.getByRole("button", { name: "Create group" }).click();
    await expect(settings.getByRole("heading", { name: "Area", exact: true })).toBeVisible();

    const row = settings.getByRole("listitem", { name: "Feature", exact: true });
    await row.getByRole("button", { name: "Actions for Feature" }).click();
    await page.getByRole("menuitem", { name: "Move to group" }).hover();
    await expect(page.getByRole("menuitemradio", { name: "Area", exact: true })).toBeVisible();
    await capture("move-to-group");
    await page.getByRole("menuitemradio", { name: "Area", exact: true }).click();
    await expect(settings.getByRole("status")).toHaveText("Feature moved to Area");
    await settings.getByRole("button", { name: "Undo", exact: true }).click();
    const area = settings.getByRole("button", { name: "Actions for group Area", exact: true });
    await area.click();
    await capture("group-menu");
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    await settings.getByRole("textbox", { name: "Group name" }).fill("Surface");
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    await settings.getByRole("button", { name: "Actions for group Surface", exact: true }).click();
    await page.getByRole("menuitem", { name: "Delete group", exact: true }).click();
    await expect(settings.getByRole("status")).toHaveText("Surface deleted");
    await capture("group-deleted");
    await settings.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(settings.getByRole("heading", { name: "Surface", exact: true })).toBeVisible();
    const typeMenu = settings.getByRole("button", { name: "Actions for group Type", exact: true });
    await typeMenu.click();
    await page.getByRole("menuitemradio", { name: "Several per Task", exact: true }).click();
    await expect(settings.getByRole("status")).toContainText(
      "Type now allows several labels per Task",
    );
    await fixture.client.mutate({
      type: "taskLabels.create",
      payload: { id: "bug-replay", name: "Bug" },
      mutationId: crypto.randomUUID(),
    });
    await fixture.client.mutate({
      type: "tasks.update",
      payload: { id: "group-task", addLabelIds: ["bug-replay"] },
      mutationId: crypto.randomUUID(),
    });
    await typeMenu.click();
    await page.getByRole("menuitemradio", { name: "One per Task", exact: true }).click();
    await expect(settings.getByRole("status")).toContainText(
      "1 Task keeps several until you change it.",
    );
    await capture("group-one");
    await settings.getByRole("button", { name: "Close Workspace settings" }).click();

    await page.getByRole("button", { name: "New Task", exact: true }).click();
    const draft = page.getByRole("dialog", { name: "New Task" });
    await draft.getByRole("button", { name: "Change labels", exact: true }).click();
    await search.fill("Bug");
    await search.press("Enter");
    await search.fill("Feature");
    await expect(feature).toContainText("Replaces Bug");
    await search.press("Enter");
    await expect(feature).toHaveAttribute("aria-selected", "true");
    await expect(bug).toHaveAttribute("aria-selected", "false");
    await search.press("Escape");
    await expect(draft.getByRole("button", { name: /Feature/ })).toBeVisible();
    await expect(draft.getByRole("button", { name: /Bug/ })).toHaveCount(0);
    await draft.getByRole("button", { name: "Close", exact: true }).click();
    await expect(draft).toBeHidden();

    await page.getByRole("button", { name: "Labels", exact: true }).click();
    const filter = page.getByRole("dialog", { name: "Filter by label", exact: true });
    await filter.getByRole("option", { name: /^Type,/ }).click();
    await expect(task).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Labels any of Type", exact: true }),
    ).toBeVisible();
  } finally {
    await fixture.dispose();
  }
}

test("manages Task label groups and replaces exclusive labels", async ({ browser }) => {
  test.setTimeout(90_000);
  await verifyLabelGroups(browser, "web");
});

test("manages Task label groups and replaces exclusive labels in Electron @desktop", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  await verifyLabelGroups(browser, "desktop");
});
