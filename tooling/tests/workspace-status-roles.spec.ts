import { expect, test, type Browser, type Locator } from "@playwright/test";

import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";
import { workspacePageRow } from "./web-shell-page.ts";

test.use({ actionTimeout: 10_000 });

function statusRow(settings: Locator, name: string): Locator {
  return settings.getByRole("listitem", {
    name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")},`),
  });
}

async function verifyStatusRoles(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const mutate = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ type, payload, mutationId: crypto.randomUUID() });
    await mutate("taskStatuses.create", {
      id: "status_next_up",
      name: "Next up",
      description: "Picked for this week. Start these first.",
      category: "unstarted",
      position: 1,
      color: "label-teal",
    });
    await mutate("taskStatuses.create", {
      id: "status_staging",
      name: "Staging",
      description: "Merged after review and on staging. Check it there before the release.",
      category: "started",
      position: 3,
      color: "label-violet",
    });

    const member = await fixture.openMember();
    const memberUrl = new URL(member.url());
    memberUrl.searchParams.set("workspaceSettings", "general");
    await member.goto(memberUrl.href);
    const settings = member.getByRole("dialog", { name: "Workspace settings: Payments" });
    await expect(settings).toBeVisible();
    await settings.getByRole("link", { name: "Statuses" }).click();
    await expect(settings.getByRole("heading", { name: "Statuses" })).toBeVisible();

    await expect(
      settings.getByRole("heading", { name: "Sigo moves Tasks", exact: true }),
    ).toBeVisible();
    await expect(
      settings.getByText(
        "Where a Task goes when something happens to it. Anyone can still move it by hand.",
        { exact: true },
      ),
    ).toBeVisible();
    for (const [rowLabel, holder, allowed] of [
      ["New Tasks start in", "Planned", "Any Backlog or Unstarted status"],
      ["When a Bot starts work", "In progress", "Any Started status"],
      ["When review is requested", "In review", "Any Started status"],
      ["When changes are requested", "Changes requested", "Any Started status"],
      ["When work is accepted", "Accepted", "Any Completed status"],
      ["When a Task is canceled", "Canceled", "Any Canceled status"],
      ["When a Task is a duplicate", "Duplicate", "Any Canceled status"],
    ] as const) {
      await expect(
        settings.getByRole("button", { name: `${rowLabel}: ${holder}`, exact: true }),
      ).toBeVisible();
      await expect(settings.getByText(allowed, { exact: true }).first()).toBeVisible();
    }
    await expect(statusRow(settings, "Planned")).toContainText("New Tasks");
    const notice = settings.locator('[data-slot="workspace-status-notice"]');
    const capture = (state: string) =>
      captureProjectDesign(member, platform, "DeskWorkspaceStatuses", { state });

    await settings
      .getByRole("button", { name: "New Tasks start in: Planned", exact: true })
      .click();
    const rolePicker = member.getByRole("dialog", { name: "New Tasks start in" });
    const roleInput = rolePicker.getByRole("combobox", { name: "New Tasks start in…" });
    await expect(roleInput).toBeFocused();
    await expect(rolePicker.getByText("Any Backlog or Unstarted status")).toHaveCount(0);
    await expect(rolePicker.getByRole("option", { name: "Backlog", exact: true })).toBeVisible();
    await expect(
      rolePicker.getByRole("option", { name: "Planned, current", exact: true }),
    ).toBeVisible();
    await expect(rolePicker.getByRole("option", { name: "Next up", exact: true })).toBeVisible();
    await expect(rolePicker.getByRole("option", { name: /In progress/ })).toHaveCount(0);
    await expect(
      rolePicker.getByText("New Tasks can only start in a Backlog or Unstarted status.", {
        exact: true,
      }),
    ).toBeVisible();
    await roleInput.press("ArrowDown");
    await expect(rolePicker.getByRole("option", { name: "Next up", exact: true })).toHaveAttribute(
      "data-active",
      "true",
    );
    await capture("roles");
    await rolePicker.getByRole("option", { name: "Next up", exact: true }).click();
    await expect(rolePicker).toHaveCount(0);
    await expect(notice).toContainText("New Tasks now start in Next up");
    await expect(notice.getByRole("button", { name: /Undo/ })).toBeVisible();
    await expect(
      settings.getByRole("button", { name: "New Tasks start in: Next up", exact: true }),
    ).toBeVisible();
    await expect(statusRow(settings, "Planned")).not.toContainText("New Tasks");
    await expect(statusRow(settings, "Next up")).toContainText("New Tasks");
    await capture("role-moved");

    await notice.getByRole("button", { name: /Undo/ }).click();
    await expect(notice).toHaveCount(0);
    await expect(
      settings.getByRole("button", { name: "New Tasks start in: Planned", exact: true }),
    ).toBeVisible();
    await expect(statusRow(settings, "Planned")).toContainText("New Tasks");
    await expect(statusRow(settings, "Next up")).not.toContainText("New Tasks");

    await settings
      .getByRole("button", { name: "When review is requested: In review", exact: true })
      .click();
    const reviewPicker = member.getByRole("dialog", { name: "When review is requested" });
    await expect(
      reviewPicker.getByRole("option", { name: "In progress", exact: true }),
    ).toBeVisible();
    await expect(
      reviewPicker.getByRole("option", { name: "In review, current", exact: true }),
    ).toBeVisible();
    await expect(
      reviewPicker.getByRole("option", { name: "Changes requested", exact: true }),
    ).toBeVisible();
    await expect(reviewPicker.getByRole("option", { name: /Planned/ })).toHaveCount(0);
    await expect(
      reviewPicker.getByText("Review requests can only go to a Started status.", {
        exact: true,
      }),
    ).toBeVisible();
    await reviewPicker.getByRole("option", { name: "In progress", exact: true }).click();
    await expect(notice).toContainText("Review requests now go to In progress");
    await expect(statusRow(settings, "In progress")).toContainText("Review requests");
    await expect(statusRow(settings, "In review")).not.toContainText("Review requests");

    // The notice shows before the Service has stored Mei's move, and Leen's move has to come after it.
    await expect
      .poll(async () => {
        const snapshot = await fixture.client.pull({ sinceSeq: 0 });
        if (snapshot.mode !== "snapshot") throw new Error("Expected status snapshot.");
        const statuses = snapshot.collections?.find(
          ({ collection }) => collection === "task_statuses",
        )?.items as readonly { readonly name: string; readonly roles: readonly string[] }[];
        return statuses.find(({ roles }) => roles.includes("review_requested"))?.name;
      })
      .toBe("In progress");
    // Another member moves the role after Mei did; the old notice's Undo must be refused by name.
    await mutate("taskStatuses.moveRole", {
      role: "review_requested",
      statusId: "status_changes_requested",
    });
    await expect(
      settings.getByRole("button", {
        name: "When review is requested: Changes requested",
        exact: true,
      }),
    ).toBeVisible();
    await expect(statusRow(settings, "Changes requested")).toContainText("Review requests");
    await notice.getByRole("button", { name: /Undo/ }).click();
    await expect(notice.locator('[role="alert"]')).toContainText("Could not undo");
    await expect(notice).toContainText(
      "Leen moved Review requests after you did. Nothing changed.",
    );
    await expect(notice.getByRole("button", { name: /Undo/ })).toHaveCount(0);
    await expect(
      settings.getByRole("button", {
        name: "When review is requested: Changes requested",
        exact: true,
      }),
    ).toBeVisible();
    await capture("undo-refused");

    await settings
      .getByRole("button", { name: "New Tasks start in: Planned", exact: true })
      .click();
    const nextPicker = member.getByRole("dialog", { name: "New Tasks start in" });
    await nextPicker.getByRole("option", { name: "Next up", exact: true }).click();
    await expect(notice).toContainText("New Tasks now start in Next up");
    await settings.getByRole("button", { name: "Close Workspace settings" }).click();
    await expect(settings).toHaveCount(0);
    await workspacePageRow(member, "Tasks").click();

    await member.getByRole("button", { name: "New Task", exact: true }).click();
    const newTask = member.getByRole("dialog", { name: "New Task" });
    await expect(newTask.getByRole("button", { name: "Status: Next up" })).toBeVisible();
    await newTask.getByRole("textbox", { name: "Title" }).fill("Role default task");
    await newTask.getByRole("button", { name: /Create Task/ }).click();
    await expect(newTask).toHaveCount(0);
    await expect(member.getByRole("link", { name: /Role default task, Next up/ })).toBeVisible();
  } finally {
    await fixture.dispose();
  }
}

test("moves, undoes, and refuses stale Task status role moves in Workspace settings", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await verifyStatusRoles(browser, "web");
});
