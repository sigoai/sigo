import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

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
    await expect(picker).toHaveCSS("width", "320px");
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
    if (process.env.SIGO_DESIGN_SHOTS) {
      await filter.getByRole("combobox").press("Escape");
      await captureLabelPickerWithBoardVocabulary(fixture, page, picker, platform);
    }
  } finally {
    await fixture.dispose();
  }
}

const BOARD_VOCABULARY = [
  ["checkout", "Checkout", "label-blue", "The cart, the payment form, and the pay button.", "area"],
  ["infra", "Infra", "label-violet", "Webhooks, queues, renderers, and deploys.", "area"],
  [
    "payouts",
    "Payouts",
    "label-green",
    "Money sent to merchants, and the reports they download.",
    "area",
  ],
  [
    "accessibility",
    "Accessibility",
    "label-orange",
    "Keyboard, screen reader, or contrast problems.",
    null,
  ],
  ["copy", "Copy", "label-orange", "Words people read in the product or in email.", null],
  [
    "needs-reproduction",
    "Needs reproduction on a physical iPhone or iPad",
    "label-red",
    "Someone has to see it happen on real hardware before work starts. Say which device and system version in a comment.",
    null,
  ],
  ["refund", "Refund", "label-green", "Money going back to a customer, in part or in full.", null],
  [
    "safari",
    "Safari",
    "label-teal",
    "Only happens in Safari, including the Apple Pay sheet.",
    null,
  ],
  [
    "tech-debt",
    "Tech debt",
    "label-gray",
    "Nothing visible changes, but later work gets easier.",
    null,
  ],
  [
    "triage",
    "Triage",
    "label-gray",
    "Nobody has looked at this yet. Remove it once someone has.",
    null,
  ],
  ["bugs", "Bugs", "label-yellow", "", null],
] as const;

async function captureLabelPickerWithBoardVocabulary(
  fixture: Awaited<ReturnType<typeof startProjectAcceptance>>,
  page: Page,
  picker: Locator,
  platform: ProjectPlatform,
) {
  const mutate = (type: string, payload: Record<string, unknown>) =>
    fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
  await mutate("taskLabelGroups.edit", {
    kind: "create",
    id: "area",
    name: "Area",
    selection: "many",
  });
  for (const [id, name, color, description, groupId] of BOARD_VOCABULARY) {
    await mutate("taskLabels.create", { id, name, color, description, groupId });
  }
  await mutate("tasks.create", {
    id: "picker-board-task",
    title: "Checkout accessibility",
    labelIds: ["bug-replay", "safari"],
  });
  await page.evaluate(
    ({ serviceOrigin, workspaceId, accountId }) => {
      const key =
        "sigo:task-label-recent:v1:" +
        [serviceOrigin, workspaceId, accountId].map(encodeURIComponent).join(":");
      localStorage.setItem(key, JSON.stringify(["payouts", "copy", "tech-debt"]));
    },
    {
      serviceOrigin: fixture.service.origin.origin,
      workspaceId: fixture.workspace.id,
      accountId: fixture.member.accountId,
    },
  );

  const task = page.getByRole("link", { name: /Checkout accessibility/ });
  await task.focus();
  await page.keyboard.press("l");
  const field = picker.getByRole("combobox");
  const options = picker.getByRole("option");
  const feature = picker.getByRole("option", { name: /^Feature, Type/ });
  await expect(options).toHaveCount(14);
  const featureIndex = (await options.allTextContents()).findIndex((name) =>
    name.includes("Feature"),
  );
  const activeID = await field.getAttribute("aria-activedescendant");
  const currentIndex = (await options.evaluateAll((rows) => rows.map(({ id }) => id))).indexOf(
    activeID ?? "",
  );
  expect(featureIndex).toBeGreaterThan(currentIndex);
  for (let step = currentIndex; step < featureIndex; step++) await field.press("ArrowDown");
  await expect(feature).toContainText("Replaces Bug");
  await picker.getByRole("listbox").evaluate((list) => {
    list.scrollTop = list.scrollHeight;
  });
  await captureProjectDesign(picker, platform, "LabelPicker", { state: "groups" }, undefined, {
    includeTaskToast: true,
  });

  await field.fill("type");
  await field.press("ArrowDown");
  await field.press("ArrowDown");
  await expect(picker.getByRole("option", { name: /^Improvement, Type/ })).toContainText(
    "Replaces Bug",
  );
  await captureProjectDesign(
    picker,
    platform,
    "LabelPicker",
    { state: "search-group" },
    undefined,
    { includeTaskToast: true },
  );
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
