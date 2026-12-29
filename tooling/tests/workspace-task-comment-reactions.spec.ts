import { expect, test, type Page } from "@playwright/test";

import { POST_COMMENT_MUTATION } from "../../contexts/comments/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { startProjectAcceptance } from "./project-acceptance-fixture.ts";

// Emoji reactions between two people (TaskActivity board, decision 0215, ADR-0112).

const TITLE = "Fix Safari pay click";
const TEXT = "Only Safari 17 is affected.";

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const comment = (page: Page) => activity(page).getByRole("article").filter({ hasText: TEXT });
const chips = (page: Page) => comment(page).getByRole("group", { name: "Reactions" });
const chip = (page: Page, emoji: string) =>
  chips(page).getByRole("button", { name: new RegExp(`^${emoji} `) });

async function openTask(page: Page) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name: TITLE }).click();
  await expect(comment(page)).toBeVisible();
}

async function openReactions(page: Page) {
  await comment(page).hover();
  await comment(page)
    .getByRole("button", { name: /^React to/ })
    .click();
  await expect(page.getByRole("menu", { name: "React" })).toBeVisible();
}

test("two people react to a comment, also offline, and see who did", async ({ browser }) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const client = createWorkspaceHttpClient({
      workspaceId: fixture.workspace.id,
      serviceOrigin: fixture.service.origin.origin,
      getToken: () => fixture.member.sessionToken,
    });
    const send = (type: string, payload: Record<string, unknown>) =>
      client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    await send(CREATE_TASK_MUTATION, { id: "pay-click", title: TITLE });
    await send(POST_COMMENT_MUTATION, {
      id: "first",
      subject: { kind: "task", id: "pay-click" },
      body: TEXT,
    });
    const mei = await fixture.openMember();
    const guest = await fixture.openGuest();
    await openTask(mei);
    await openTask(guest);

    // One of the common emoji, seen by the other with the name of the person.
    await openReactions(guest);
    await guest.getByRole("menuitemcheckbox", { name: "Thumbs up" }).click();
    await expect(chip(guest, "👍")).toHaveAccessibleName("👍 1: You");
    await expect(chip(mei, "👍")).toHaveAttribute("aria-pressed", "false");
    await expect(chip(mei, "👍")).toHaveAttribute("title", /^(?!You)./);

    // Offline: join one, and add another from the whole list, which was opened before.
    await openReactions(mei);
    await mei.getByRole("menuitem", { name: "All emoji" }).click();
    await expect(mei.getByRole("option", { name: "rocket", exact: true })).toBeAttached();
    await mei.keyboard.press("Escape");
    await mei.context().setOffline(true);
    await chip(mei, "👍").click();
    await expect(chip(mei, "👍")).toHaveText("👍2");
    await openReactions(mei);
    await mei.getByRole("menuitem", { name: "All emoji" }).click();
    await mei.keyboard.type("rocket");
    await mei.keyboard.press("Enter");
    await expect(chip(mei, "🚀")).toHaveText("🚀1");
    await expect(chip(guest, "👍")).toHaveText("👍1");
    await mei.context().setOffline(false);
    await expect(chip(guest, "👍")).toHaveText("👍2", { timeout: 20_000 });
    await expect(chip(guest, "🚀")).toHaveText("🚀1");

    // Taken back, and still so after a new start.
    await chip(mei, "👍").click();
    await expect(chip(guest, "👍")).toHaveText("👍1");
    await expect(chip(guest, "👍")).toHaveAccessibleName("👍 1: You");
    await mei.reload();
    await expect(chip(mei, "🚀")).toHaveAttribute("aria-pressed", "true");
    await expect(chip(mei, "👍")).toHaveAttribute("aria-pressed", "false");

    // They go and come back with the comment.
    await comment(mei).hover();
    await comment(mei)
      .getByRole("button", { name: /^More actions/ })
      .click();
    await mei.getByRole("menuitem", { name: "Delete", exact: true }).click();
    for (const page of [mei, guest]) await expect(comment(page)).toHaveCount(0);
    await mei.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    for (const page of [mei, guest]) {
      await expect(chip(page, "👍")).toHaveText("👍1");
      await expect(chip(page, "🚀")).toHaveText("🚀1");
    }
  } finally {
    await fixture.dispose();
  }
});
