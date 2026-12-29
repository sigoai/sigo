import { expect, test, type Page } from "@playwright/test";

import { POST_COMMENT_MUTATION } from "../../contexts/comments/src/contract.ts";
import { CREATE_TASK_MUTATION, UPDATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";

// Who follows a Task (decision 0215, ADR-0112).

const TITLE = "Fix Safari pay click";

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const control = (page: Page, name: "Follow" | "Following") =>
  activity(page).getByRole("button", { name, exact: true });
const offlineStatus = (page: Page) => page.locator('[data-slot="workspace-offline-status"]');

async function openTask(page: Page) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name: TITLE }).click();
}

async function comment(page: Page, text: string) {
  await activity(page).getByRole("textbox", { name: "Add a comment", exact: true }).click();
  await page.keyboard.type(text);
  await page.keyboard.press(`${projectMod}+Enter`);
  await expect(activity(page).getByRole("article").filter({ hasText: text })).toHaveCount(1);
}

/** Reads who else follows the Task, as a person does. */
async function expectOthers(page: Page, text: string) {
  await page.mouse.move(0, 0);
  await activity(page)
    .getByRole("button", { name: /^Follow/ })
    .hover();
  await expect(page.getByRole("tooltip")).toContainText(text);
}

function sender(fixture: ProjectAcceptance, { sessionToken }: { readonly sessionToken: string }) {
  const client = createWorkspaceHttpClient({
    workspaceId: fixture.workspace.id,
    serviceOrigin: fixture.service.origin.origin,
    getToken: () => sessionToken,
  });
  return (type: string, payload: Record<string, unknown>) =>
    client.mutate({ mutationId: crypto.randomUUID(), type, payload });
}

test("people who have to do with a Task follow it until they say otherwise", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const leen = sender(fixture, fixture.owner);
    const { accountId: mei } = fixture.member;
    await leen(CREATE_TASK_MUTATION, { id: "pay-click", title: TITLE });
    // The Guest is there first, so that the others know their name.
    const guest = await fixture.openGuest();
    const owner = await fixture.openOwner();
    const member = await fixture.openMember();
    for (const page of [owner, member, guest]) await openTask(page);

    // Leen made the Task. A comment is a reason to follow it, and so is getting it. A Guest may as well.
    await expect(control(owner, "Following")).toBeVisible();
    await expect(control(member, "Follow")).toBeVisible();
    await comment(guest, "It fails for me too.");
    await expect(control(guest, "Following")).toBeVisible();
    await leen(UPDATE_TASK_MUTATION, {
      id: "pay-click",
      assignee: { kind: "member", accountId: mei },
    });
    await expect(control(member, "Following")).toBeVisible();
    await expectOthers(owner, "Guest observer and Mei follow it too");

    // Mei stops without a connection. It holds at once and after a restart of the app.
    await member.context().setOffline(true);
    await control(member, "Following").click();
    await expect(control(member, "Follow")).toBeVisible();
    await expectOthers(owner, "Guest observer and Mei follow it too");
    await member.context().setOffline(false);
    await expect(offlineStatus(member)).toHaveCount(0, { timeout: 20_000 });
    await expectOthers(owner, "Guest observer follows it too");

    // Nothing but Mei makes her follow it again.
    await comment(member, "I looked at it.");
    await leen(UPDATE_TASK_MUTATION, { id: "pay-click", assignee: null });
    await leen(UPDATE_TASK_MUTATION, {
      id: "pay-click",
      assignee: { kind: "member", accountId: mei },
    });
    await sender(fixture, fixture.member)(POST_COMMENT_MUTATION, {
      id: "last",
      subject: { kind: "task", id: "pay-click" },
      body: "It is WebKit.",
    });
    await expect(activity(member).getByRole("article").last()).toContainText("It is WebKit.");
    await expect(control(member, "Follow")).toBeVisible();
    await member.reload();
    await expect(control(member, "Follow")).toBeVisible();
    await control(member, "Follow").click();
    await expect(control(member, "Following")).toBeVisible();
    await expectOthers(owner, "Guest observer and Mei follow it too");

    // Whoever leaves the Workspace follows nothing.
    const removed = await fixture.service.fetch(
      `/v1/workspaces/${fixture.workspace.id}/members/${mei}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${fixture.owner.sessionToken}` },
      },
    );
    expect(removed.ok).toBe(true);
    await expectOthers(owner, "Guest observer follows it too");
  } finally {
    await fixture.dispose();
  }
});

test("a Task made offline is followed at once, and stays unfollowed when it is sent", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const page = await fixture.openOwner();
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();
    await page.getByRole("button", { name: "New Task" }).first().click();
    await page.context().setOffline(true);
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox").first().click();
    await page.keyboard.type(TITLE);
    await page.keyboard.press(`${projectMod}+Enter`);
    await page.getByRole("link", { name: TITLE }).click();
    await control(page, "Following").click();
    await expect(control(page, "Follow")).toBeVisible();
    await page.context().setOffline(false);
    await expect(offlineStatus(page)).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByText("PAY-1", { exact: true }).first()).toBeVisible();
    await expect(control(page, "Follow")).toBeVisible();
  } finally {
    await fixture.dispose();
  }
});
