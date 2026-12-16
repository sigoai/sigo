import { expect, test, type Browser } from "@playwright/test";

import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

test.use({ actionTimeout: 10_000 });

async function verifyLabelSettings(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const mutate = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    await mutate("taskLabels.create", { id: "bug", name: "Bug", color: "label-red" });
    await mutate("taskLabels.create", {
      id: "checkout",
      name: "Checkout",
      color: "label-blue",
      description: "The cart and pay button.",
    });
    for (const [id, title, statusId] of [
      ["open", "Open checkout", "status_planned"],
      ["accepted", "Accepted checkout", "status_accepted"],
      ["canceled", "Canceled checkout", "status_canceled"],
      ["deleted", "Deleted checkout", "status_planned"],
    ] as const) {
      await mutate("tasks.create", { id, title, statusId, labelIds: ["checkout"] });
    }
    await mutate("tasks.delete", { id: "deleted" });

    const member = await fixture.openMember();
    await member.getByRole("tab", { name: "Tasks", exact: true }).press("Enter");
    const task = member.getByRole("link", { name: /Open checkout/ });
    await task.focus();
    await member.keyboard.press("l");
    const picker = member.getByRole("dialog", { name: "Labels" });
    await picker.getByRole("combobox").fill("Checkout");
    await expect(picker.getByText("The cart and pay button.", { exact: true })).toBeVisible();
    await member.getByRole("button", { name: "Manage labels…" }).click();
    const settings = member.getByRole("dialog", { name: "Workspace settings: Payments" });
    const row = (name: string) => settings.getByRole("listitem", { name, exact: true });
    const filter = settings.getByRole("searchbox", { name: "Filter labels" });
    const finish = (state: string) =>
      captureProjectDesign(member, platform, "DeskWorkspaceLabels", { state });
    await expect(row("Bug")).toContainText("Add when to use it");
    await finish("active");
    await row("Bug").getByRole("button", { name: "Actions for Bug" }).click();
    await expect(member.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await finish("menu");
    await member.keyboard.press("Escape");
    await filter.fill("button");
    await expect(row("Checkout")).toBeVisible();
    await expect(row("Bug")).toHaveCount(0);
    await finish("filter");
    await filter.fill("Onboarding");
    await finish("no-match");
    await settings.getByRole("button", { name: 'Create "Onboarding"' }).click();
    const nameField = settings.getByRole("textbox", { name: "Name", exact: true });
    await expect(nameField).toHaveValue("Onboarding");
    await finish("create");
    await settings.getByRole("textbox", { name: "When to use it" }).fill("Helping new customers.");
    await settings.getByRole("radio", { name: "Green" }).click();
    await settings.getByRole("button", { name: "Create label" }).click();
    await expect(row("Onboarding")).toBeVisible();
    await filter.clear();
    await row("Checkout").getByRole("button", { name: "Checkout", exact: true }).click();
    await finish("edit");
    await nameField.fill("bug");
    await expect(settings.getByRole("alert")).toHaveText("Bug already exists.");
    await finish("name-taken");
    await nameField.fill("Payments");
    await settings.getByRole("button", { name: "Save", exact: true }).click();
    await expect(row("Payments")).toBeVisible();

    await row("Payments")
      .getByRole("button", { name: /^Color of Payments/ })
      .click();
    await finish("color");
    await member
      .getByRole("dialog", { name: "Color of Payments" })
      .getByRole("radio", { name: "Violet" })
      .click();
    await expect(row("Payments").getByRole("button", { name: /Violet/ })).toBeVisible();

    await row("Payments").getByRole("link", { name: "3 Tasks with Payments" }).click();
    await expect(settings).toBeHidden();
    await expect(task).toBeVisible();
    await expect(member.getByRole("radio", { name: "All tasks" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(member.getByRole("button", { name: "Labels any of Payments" })).toBeVisible();
    await member.getByRole("button", { name: /Completed\s*1/ }).click();
    await expect(member.getByRole("link", { name: /Accepted checkout/ })).toBeVisible();
    await member.getByRole("button", { name: /Canceled\s*1/ }).click();
    await expect(member.getByRole("link", { name: /Canceled checkout/ })).toBeVisible();
    await expect(member.getByText("Deleted checkout", { exact: true })).toHaveCount(0);

    if (platform === "web") {
      const owner = await fixture.openOwner();
      const ownerLabels = new URL(owner.url());
      ownerLabels.searchParams.set("workspaceSettings", "labels");
      await owner.goto(ownerLabels.href);
      const ownerSettings = owner.getByRole("dialog", { name: "Workspace settings: Payments" });
      await expect(ownerSettings.getByRole("button", { name: "New label" })).toBeEnabled();

      await member.getByRole("button", { name: "New Task", exact: true }).click();
      const newTask = member.getByRole("dialog", { name: "New Task" });
      const title = newTask.getByRole("textbox", { name: "Title" });
      await title.fill("Draft for a teammate");
      await newTask.getByRole("button", { name: "Change labels" }).click();
      await member.getByRole("button", { name: "Manage labels…" }).click();
      await expect(settings).toBeVisible();
      await expect(newTask).toHaveCount(0);
      await settings.getByRole("button", { name: "Close Workspace settings" }).click();
      await member.getByRole("button", { name: "New Task", exact: true }).click();
      await expect(title).toHaveValue("Draft for a teammate");
      await title.press("Escape");

      const memberLabels = new URL(member.url());
      memberLabels.searchParams.set("workspaceSettings", "labels");
      await member.goto(memberLabels.href);
      const ownerLabel = ownerSettings.getByRole("listitem", { name: "Payments", exact: true });
      await expect(ownerLabel).toBeVisible();
      await expect(row("Payments")).toBeVisible();
      await member.context().setOffline(true);
      await row("Payments").getByRole("button", { name: "Payments", exact: true }).click();
      await nameField.fill("Billing");
      await settings.getByRole("button", { name: "Save", exact: true }).click();
      await expect(row("Billing")).toBeVisible();
      await expect(ownerLabel).toBeVisible();
      await member.context().setOffline(false);
      await expect(
        ownerSettings.getByRole("listitem", { name: "Billing", exact: true }),
      ).toBeVisible();
      await row("Billing").getByRole("button", { name: "Billing", exact: true }).click();
      await nameField.fill("Billing issues");
      await settings.getByRole("button", { name: "Save", exact: true }).click();
      await expect(
        ownerSettings.getByRole("listitem", { name: "Billing issues", exact: true }),
      ).toBeVisible({ timeout: 1_000 });

      await member.context().setOffline(true);
      await row("Billing issues")
        .getByRole("button", { name: "Billing issues", exact: true })
        .click();
      await nameField.fill("Concurrent name");
      await settings.getByRole("button", { name: "Save", exact: true }).click();
      await expect(row("Concurrent name")).toBeVisible();
      await mutate("taskLabels.create", { id: "concurrent", name: "Concurrent name" });
      await member.context().setOffline(false);
      await expect(settings.getByRole("alert")).toContainText("Concurrent name already exists.");
      await expect(row("Billing issues")).toBeVisible();

      const guest = await fixture.openGuest();
      const guestLabels = new URL(guest.url());
      guestLabels.searchParams.set("workspaceSettings", "labels");
      await guest.goto(guestLabels.href);
      await expect(guest.getByRole("dialog", { name: "Workspace settings: Payments" })).toHaveCount(
        0,
      );
      await expect
        .poll(() => new URL(guest.url()).searchParams.has("workspaceSettings"))
        .toBe(false);
    }
  } finally {
    await fixture.dispose();
  }
}

test("manages Task labels in Workspace settings", async ({ browser }) => {
  test.setTimeout(90_000);
  await verifyLabelSettings(browser, "web");
});

test("manages Task labels in Workspace settings in Electron @desktop", async ({ browser }) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires an Electron graphical session.");
  test.setTimeout(120_000);
  await verifyLabelSettings(browser, "desktop");
});
