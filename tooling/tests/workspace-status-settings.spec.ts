import { expect, test, type Browser, type Locator } from "@playwright/test";

import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

test.use({ actionTimeout: 10_000 });

function statusRow(settings: Locator, name: string): Locator {
  return settings.getByRole("listitem", {
    name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")},`),
  });
}

async function verifyStatusSettings(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const member = await fixture.openMember();
    const memberUrl = new URL(member.url());
    memberUrl.searchParams.set("workspaceSettings", "general");
    await member.goto(memberUrl.href);
    const settings = member.getByRole("dialog", { name: "Workspace settings: Payments" });
    await expect(settings).toBeVisible();
    await settings.getByRole("link", { name: "Statuses" }).click();
    await expect(settings.getByRole("heading", { name: "Statuses" })).toBeVisible();
    await expect(
      settings.getByText(
        "Every status belongs to a category. The category sets the icon, the order in lists, and whether a Task counts as done.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(statusRow(settings, "Planned")).toContainText("Add when to use it");
    await expect(statusRow(settings, "Planned")).toContainText("New Tasks");
    const capture = (state: string) =>
      captureProjectDesign(member, platform, "DeskWorkspaceStatuses", { state });
    await capture("owner");

    async function addStaging() {
      await settings.getByRole("button", { name: "Add a status to Started" }).click();
      const form = settings.getByRole("form", { name: "New status in Started" });
      const name = form.getByRole("textbox", { name: "Name" });
      await expect(name).toBeFocused();
      await expect(
        form.getByText("In Started, so Tasks in it are open. A status keeps its category.", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(form.getByRole("radio", { name: "Orange" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await name.fill("Staging");
      await form
        .getByRole("textbox", { name: "When to use it" })
        .fill("Merged after review and on staging. Check it there before the release.");
      await form.getByRole("button", { name: "Add status" }).click();
      await expect(statusRow(settings, "Staging")).toBeVisible();
    }

    await settings.getByRole("button", { name: "Add a status to Started" }).click();
    const createForm = settings.getByRole("form", { name: "New status in Started" });
    await createForm.getByRole("textbox", { name: "Name" }).fill("Staging");
    await capture("adding");
    await createForm.getByRole("button", { name: "Cancel" }).click();
    await addStaging();

    const notice = settings.locator('[data-slot="workspace-status-notice"]');
    await expect(notice).toContainText("Staging added");
    await expect(notice.getByRole("button", { name: /Undo/ })).toBeVisible();
    await notice.getByRole("button", { name: /Undo/ }).click();
    await expect(statusRow(settings, "Staging")).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    await addStaging();

    await statusRow(settings, "Staging")
      .getByRole("button", { name: "Staging", exact: true })
      .click();
    const editForm = settings.getByRole("form", { name: "Edit Staging" });
    const editName = editForm.getByRole("textbox", { name: "Name" });
    await expect(editName).toBeFocused();
    await capture("editing");
    await editName.fill("x".repeat(51));
    await expect(editForm.getByRole("alert")).toHaveText(
      "A status name can have up to 50 characters.",
    );
    await editName.fill("In review");
    await expect(editForm.getByRole("alert")).toHaveText("In review already exists.");
    await capture("name-taken");
    await expect(editForm.getByRole("button", { name: "Save" })).toBeDisabled();
    await editName.fill("Staging QA");
    await editForm
      .getByRole("textbox", { name: "When to use it" })
      .fill("Checked on staging before release.");
    await editForm.getByRole("radio", { name: "Violet" }).click();
    await editForm.getByRole("button", { name: "Save" }).click();
    await expect(notice).toContainText("Staging renamed to Staging QA");
    await expect(statusRow(settings, "Staging QA")).toContainText(
      "Checked on staging before release.",
    );
    await expect(
      statusRow(settings, "Staging QA").getByRole("button", {
        name: /Color of Staging QA: Violet/,
      }),
    ).toBeVisible();
    await notice.getByRole("button", { name: /Undo/ }).click();
    await expect(statusRow(settings, "Staging")).toBeVisible();
    await expect(statusRow(settings, "Staging")).toContainText(
      "Merged after review and on staging. Check it there before the release.",
    );
    await expect(
      statusRow(settings, "Staging").getByRole("button", { name: /Color of Staging: Orange/ }),
    ).toBeVisible();

    await statusRow(settings, "Staging")
      .getByRole("button", { name: "Staging", exact: true })
      .click();
    await editForm.getByRole("textbox", { name: "Name" }).fill("Staging QA");
    await editForm.getByRole("button", { name: "Save" }).click();
    await expect(statusRow(settings, "Staging QA")).toBeVisible();

    await statusRow(settings, "Staging QA")
      .getByRole("button", { name: /Merged after review and on staging/ })
      .click();
    const descriptionForm = settings.getByRole("form", { name: "Edit Staging QA" });
    await expect(descriptionForm.getByRole("textbox", { name: "When to use it" })).toBeFocused();
    await descriptionForm
      .getByRole("textbox", { name: "When to use it" })
      .fill("Checked on staging before release.");
    await descriptionForm.getByRole("button", { name: "Save" }).click();
    await expect(notice).toContainText("description updated");
    await notice.getByRole("button", { name: /Undo/ }).click();
    await expect(statusRow(settings, "Staging QA")).toContainText(
      "Merged after review and on staging. Check it there before the release.",
    );
    await statusRow(settings, "Staging QA")
      .getByRole("button", { name: /Merged after review and on staging/ })
      .click();
    await descriptionForm
      .getByRole("textbox", { name: "When to use it" })
      .fill("Checked on staging before release.");
    await descriptionForm.getByRole("button", { name: "Save" }).click();
    await expect(statusRow(settings, "Staging QA")).toContainText(
      "Checked on staging before release.",
    );

    await statusRow(settings, "Staging QA")
      .getByRole("button", { name: /Color of Staging QA/ })
      .click();
    const colorDialog = member.getByRole("dialog", { name: "Color of Staging QA" });
    await expect(colorDialog).toBeVisible();
    await capture("color");
    await colorDialog.getByRole("radio", { name: "Blue" }).click();
    await expect(notice).toContainText("color changed to Blue");
    await notice.getByRole("button", { name: /Undo/ }).click();
    await expect(
      statusRow(settings, "Staging QA").getByRole("button", {
        name: /Color of Staging QA: Orange/,
      }),
    ).toBeVisible();
    await statusRow(settings, "Staging QA")
      .getByRole("button", { name: /Color of Staging QA/ })
      .click();
    await member
      .getByRole("dialog", { name: "Color of Staging QA" })
      .getByRole("radio", { name: "Blue" })
      .click();
    await expect(
      statusRow(settings, "Staging QA").getByRole("button", { name: /Color of Staging QA: Blue/ }),
    ).toBeVisible();
    await notice.getByRole("button", { name: "Dismiss notice" }).click();

    const started = settings.getByRole("region", { name: "Started", exact: true });
    const order = () =>
      started
        .locator("li[aria-label]")
        .evaluateAll((items) =>
          items.map((item) => item.getAttribute("aria-label")?.split(",")[0] ?? ""),
        );
    await statusRow(settings, "Staging QA")
      .getByRole("button", { name: "Actions for Staging QA" })
      .click();
    for (const label of ["Rename", "Edit description", "Change color", "Move up", "Move down"]) {
      await expect(member.getByRole("menuitem", { name: label, exact: true })).toBeVisible();
    }
    await capture("menu");
    await member.getByRole("menuitem", { name: "Move up", exact: true }).click();
    await expect(notice).toContainText("Staging QA moved up");
    expect(await order()).toEqual(["In progress", "In review", "Staging QA", "Changes requested"]);
    await notice.getByRole("button", { name: /Undo/ }).click();
    expect(await order()).toEqual(["In progress", "In review", "Changes requested", "Staging QA"]);

    const handle = statusRow(settings, "Staging QA").getByRole("button", {
      name: "Drag to reorder",
    });
    const dragTo = async (name: string) => {
      const source = await handle.boundingBox();
      const target = await statusRow(settings, name).boundingBox();
      if (!source || !target) throw new Error("Expected visible status rows");
      await member.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
      await member.mouse.down();
      await member.mouse.move(source.x + source.width / 2, target.y + target.height / 2, {
        steps: 12,
      });
      await member.mouse.up();
    };
    await dragTo("Planned");
    expect(await order()).toEqual(["In progress", "In review", "Changes requested", "Staging QA"]);
    await dragTo("In progress");
    await expect(notice).toContainText("Staging QA moved");
    expect(await order()).toEqual(["Staging QA", "In progress", "In review", "Changes requested"]);
    await notice.getByRole("button", { name: /Undo/ }).click();
    expect(await order()).toEqual(["In progress", "In review", "Changes requested", "Staging QA"]);
    await handle.focus();
    await member.keyboard.press("Space");
    await expect(statusRow(settings, "Staging QA")).toHaveAttribute("data-dragging", "true");
    await member.keyboard.press("ArrowUp");
    await expect(statusRow(settings, "Changes requested")).toHaveAttribute(
      "data-drop-position",
      "before",
    );
    await member.keyboard.press("ArrowUp");
    await member.keyboard.press("ArrowUp");
    await member.keyboard.press("Enter");
    await expect(handle).toBeFocused();
    expect(await order()).toEqual(["Staging QA", "In progress", "In review", "Changes requested"]);
    await member.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+z`);
    expect(await order()).toEqual(["In progress", "In review", "Changes requested", "Staging QA"]);
    await handle.focus();
    await member.keyboard.press("Space");
    await member.keyboard.press("ArrowUp");
    await member.keyboard.press("Escape");
    expect(await order()).toEqual(["In progress", "In review", "Changes requested", "Staging QA"]);

    const snapshot = await fixture.client.pull({ sinceSeq: 0 });
    if (snapshot.mode !== "snapshot") throw new Error("Expected status snapshot.");
    const statusItems = snapshot.collections?.find(
      ({ collection }) => collection === "task_statuses",
    )?.items as readonly { readonly id: string; readonly name: string }[] | undefined;
    const stagingId = statusItems?.find(({ name }) => name === "Staging QA")?.id;
    if (!stagingId) throw new Error("Expected Staging QA status.");
    await fixture.client.mutate({
      type: "tasks.create",
      mutationId: crypto.randomUUID(),
      payload: { id: "staging-1", title: "Staging card one", statusId: stagingId },
    });
    await fixture.client.mutate({
      type: "tasks.create",
      mutationId: crypto.randomUUID(),
      payload: { id: "staging-2", title: "Staging card two", statusId: stagingId },
    });
    const countLink = statusRow(settings, "Staging QA").getByRole("link", {
      name: "2 Tasks in Staging QA, open in All tasks",
    });
    await expect(countLink).toBeVisible();
    await countLink.click();
    await expect(settings).toHaveCount(0);
    await expect(member.getByRole("radio", { name: "All tasks" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(member.getByRole("button", { name: "Status Staging QA" })).toBeVisible();
    await expect(member.getByRole("link", { name: /Staging card one/ })).toBeVisible();
    await expect(member.getByRole("link", { name: /Staging card two/ })).toBeVisible();
    await member.getByRole("button", { name: "Status Staging QA" }).click();
    await expect(member.getByRole("option", { name: /^Staging QA, 2 Tasks$/ })).toBeVisible();
    await member.keyboard.press("Escape");
    await member.getByRole("radio", { name: "Kanban" }).click();
    const board = member.getByRole("region", { name: "Task Kanban" });
    await expect(board.getByRole("region", { name: "Staging QA" })).toBeVisible();
    await expect(board.getByRole("region", { name: "Staging QA" })).toContainText(
      "Staging card one",
    );

    const guest = await fixture.openGuest();
    const guestGeneral = new URL(guest.url());
    guestGeneral.searchParams.set("workspaceSettings", "general");
    await guest.goto(guestGeneral.href);
    const guestSettings = guest.getByRole("dialog", { name: "Workspace settings: Payments" });
    await expect(guestSettings).toBeVisible();
    await expect(guestSettings.getByRole("link", { name: "Statuses" })).toHaveCount(0);
    const guestStatuses = new URL(guest.url());
    guestStatuses.searchParams.set("workspaceSettings", "statuses");
    await guest.goto(guestStatuses.href);
    await expect(guest.getByRole("dialog", { name: "Workspace settings: Payments" })).toHaveCount(
      0,
    );
    await expect.poll(() => new URL(guest.url()).searchParams.has("workspaceSettings")).toBe(false);

    for (let index = 0; index < 4; index += 1) {
      await fixture.client.mutate({
        type: "taskStatuses.create",
        mutationId: crypto.randomUUID(),
        payload: {
          id: `extra-${String(index)}`,
          name: `Triage ${String(index)}`,
          ...(index === 0 && { description: "Only for escalations." }),
          category: "backlog",
          color: "label-teal",
        },
      });
    }
    const filterUrl = new URL(member.url());
    filterUrl.searchParams.set("workspaceSettings", "statuses");
    await member.goto(filterUrl.href);
    const filterSettings = member.getByRole("dialog", { name: "Workspace settings: Payments" });
    const filter = filterSettings.getByRole("searchbox", { name: "Filter statuses" });
    await expect(filter).toBeVisible();
    await filter.fill("escalations");
    await expect(statusRow(filterSettings, "Triage 0")).toBeVisible();
    await expect(statusRow(filterSettings, "In progress")).toHaveCount(0);
    await filter.fill("Triage 2");
    await expect(statusRow(filterSettings, "Triage 2")).toBeVisible();
    await expect(statusRow(filterSettings, "Triage 0")).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
}

test("adds, edits, reorders, and undoes Task statuses in Workspace settings", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await verifyStatusSettings(browser, "web");
});

test("adds, edits, reorders, and undoes Task statuses in Workspace settings in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires an Electron graphical session.");
  test.setTimeout(150_000);
  await verifyStatusSettings(browser, "desktop");
});
