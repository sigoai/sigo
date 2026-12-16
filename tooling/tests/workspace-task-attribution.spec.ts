import { expect, test, type Browser } from "@playwright/test";

import {
  CREATE_TASK_LABEL_MUTATION,
  CREATE_TASK_MUTATION,
  UPDATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { startProjectAcceptance, type ProjectPlatform } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

async function verifyTaskAttribution(browser: Browser, platform: ProjectPlatform) {
  const fixture = await startProjectAcceptance(browser, platform);
  try {
    const client = createWorkspaceHttpClient({
      workspaceId: fixture.workspace.id,
      serviceOrigin: fixture.service.origin.origin,
      getToken: () => fixture.member.sessionToken,
    });
    const mutate = (type: string, payload: Record<string, unknown>) =>
      client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    const taskId = "checkout-task";
    const reason = "The pay button stopped working in Safari 17 after the Dec 2 release.";
    const secondReason = "A failing WebKit test now reproduces it.";

    for (const [id, name] of [
      ["bug", "Bug"],
      ["safari", "Safari"],
      ["triage", "Triage"],
    ]) {
      await mutate(CREATE_TASK_LABEL_MUTATION, { id, name });
    }
    await mutate(CREATE_TASK_MUTATION, {
      id: taskId,
      title: "Fix Safari pay click",
      priority: "high",
      ownerId: fixture.member.accountId,
      dueDate: "2026-12-12",
      descriptionSource: "markdown",
      descriptionMarkdown: "The checkout page does not respond to clicks in Safari 17.",
    });
    await mutate(UPDATE_TASK_MUTATION, {
      id: taskId,
      addLabelIds: ["bug", "triage"],
      via: "Codex",
      reason,
    });
    await mutate(UPDATE_TASK_MUTATION, {
      id: taskId,
      addLabelIds: ["safari"],
      removeLabelIds: ["triage"],
      via: "Codex",
      reason: secondReason,
    });
    await mutate(UPDATE_TASK_MUTATION, {
      id: taskId,
      statusId: "status_in_progress",
      via: "Codex",
    });

    const page = await fixture.openMember();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await page.getByRole("link", { name: /Fix Safari pay click/ }).click();
    const activity = page.getByRole("region", { name: "Activity", exact: true });
    const labelRows = activity.locator('[data-event-kind="labels_changed"]');
    await expect(labelRows).toHaveCount(1);
    await expect(labelRows).toContainText("Mei via Codex added Bug and Safari");
    await expect(labelRows.getByText(reason, { exact: true })).toBeVisible();
    await expect(labelRows.getByText(secondReason, { exact: true })).toBeVisible();
    await expect(labelRows).not.toContainText("Triage");
    await expect(activity.locator('[data-event-kind="status_changed"]')).toContainText(
      "Mei via Codex set status to In progress",
    );
    await expect(activity.locator('[data-event-kind="created"]')).toContainText(
      "Mei created the Task",
    );
    await captureProjectDesign(page, platform, "DeskTaskDetail", { state: "agent-labels" }, [
      "wide",
      "narrow",
    ]);

    const literalVia = "<i>Codex</i>";
    const literalReason = "<strong>Reason</strong> [details](https://example.invalid) **plain**";
    await mutate(UPDATE_TASK_MUTATION, {
      id: taskId,
      priority: "urgent",
      via: literalVia,
      reason: literalReason,
    });
    const attributed = activity.locator('[data-event-kind="priority_changed"]').last();
    await expect(attributed.getByText(literalVia, { exact: true })).toBeVisible();
    await expect(attributed.getByText(literalReason, { exact: true })).toBeVisible();
    await expect(attributed.locator("a, i, em")).toHaveCount(0);
    await expect(attributed.getByText("Reason", { exact: true })).toHaveCount(0);

    await page.keyboard.press("p");
    await page.getByRole("menuitem", { name: "Low", exact: true }).click();
    await expect(activity.locator('[data-event-kind="priority_changed"]').last()).toContainText(
      "Mei set priority to Low",
    );
  } finally {
    await fixture.dispose();
  }
}

test("shows Task Activity attribution and groups label changes", async ({ browser }) => {
  test.setTimeout(150_000);
  await verifyTaskAttribution(browser, "web");
});

test("shows Task Activity attribution and groups label changes in Electron @desktop", async ({
  browser,
}) => {
  test.skip(process.env.SIGO_TEST_DESKTOP !== "1", "Requires Electron");
  test.setTimeout(150_000);
  await verifyTaskAttribution(browser, "desktop");
});
