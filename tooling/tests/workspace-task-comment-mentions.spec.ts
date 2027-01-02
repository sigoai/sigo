import { expect, test, type Page } from "@playwright/test";

import {
  EDIT_COMMENT_MUTATION,
  POST_COMMENT_MUTATION,
} from "../../contexts/comments/src/contract.ts";
import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  UPDATE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";

// `@` and `#` in the comments of a Task (decision 0215, ADR-0112): people name each other and other Tasks, and a Task
// says where it is mentioned.

const CLICK = "Fix Safari pay click";
const REFUND = "Refund flow";

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const texts = (page: Page) => activity(page).getByRole("article").locator(".sigo-rich-text");
const field = (page: Page) =>
  activity(page).getByRole("textbox", { name: "Add a comment", exact: true });
const mentions = (page: Page) => activity(page).locator('[data-event-kind="mentioned"]');
const options = (page: Page) => page.getByRole("option");

async function openTask(page: Page, title: string) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name: title }).click();
  await expect(field(page)).toBeVisible();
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

test("people name each other and link Tasks, and the linked Task says where", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const guest = await fixture.addGuest();
    const leenSends = sender(fixture, fixture.owner);
    await leenSends(CREATE_TASK_MUTATION, { id: "click", title: CLICK });
    await leenSends(CREATE_TASK_MUTATION, { id: "refund", title: REFUND });
    await sender(fixture, guest)(POST_COMMENT_MUTATION, {
      id: "first",
      subject: { kind: "task", id: "click" },
      body: "It fails on my iPad.",
    });

    const leen = await fixture.openOwner();
    await openTask(leen, CLICK);
    const mei = await fixture.openMember();
    await openTask(mei, REFUND);

    // The people of this Task come first, and nobody is offered to themselves.
    await field(leen).click();
    await leen.keyboard.type("@");
    await expect(options(leen)).toHaveText([/Guest observer.*Guest$/, /Mei$/]);
    await leen.keyboard.press("ArrowDown");
    await leen.keyboard.press("Enter");
    await leen.keyboard.type("see #ref");
    await expect(options(leen)).toHaveText([/PAY-2.*Refund flow/]);
    await leen.keyboard.press("Enter");
    await leen.keyboard.type("and PAY-2");
    await leen.keyboard.press(`${projectMod}+Enter`);
    const said = texts(leen).filter({ hasText: "see" });
    await expect(said).toHaveText("@Mei see PAY-2 and PAY-2");
    await expect(said.getByRole("link")).toHaveCount(2);

    // Mei has the linked Task open. It says once where it is mentioned, and leads there.
    await expect(mentions(mei)).toHaveCount(1);
    await expect(mentions(mei)).toContainText("Mentioned in PAY-1 by Leen");
    await mentions(mei).getByRole("link", { name: "PAY-1" }).click();
    await expect(texts(mei).filter({ hasText: "see" })).toBeInViewport();
    await expect(mei).toHaveURL(/\/tasks\/[^?]+\?(?:.*&)?comment=/);

    // The title and the status of a linked Task are those of now.
    const link = texts(mei).getByRole("link").first();
    await expect(link).toHaveAccessibleName(/^PAY-2 Refund flow \(.+\)$/);
    await leenSends(UPDATE_TASK_MUTATION, {
      id: "refund",
      title: "Refund in full",
      statusId: "status_in_review",
    });
    await expect(link).toHaveAttribute("title", "Refund in full (In review)");
    await link.click();
    await expect(mei).toHaveURL(/PAY-2/);
    await expect(mentions(mei)).toHaveCount(1);

    // The line follows the text of the comment.
    const row = mentions(mei);
    const url = await said.locator("xpath=ancestor::article").getAttribute("data-comment-id");
    await leenSends(EDIT_COMMENT_MUTATION, { id: url, body: "Nothing to see" });
    await expect(row).toHaveCount(0);
    await leenSends(EDIT_COMMENT_MUTATION, {
      id: url,
      body: "[@Mei](sigo://member/" + fixture.member.accountId + ") [PAY-2](sigo://task/refund)",
    });
    await expect(row).toHaveCount(1);

    // Without the Service, this device still knows whom a comment can name.
    const membersOfWorkspace = `**/v1/workspaces/${fixture.workspace.id}/members`;
    await leen.route(membersOfWorkspace, (route) => route.abort());
    await leen.reload();
    await field(leen).click();
    await leen.keyboard.type("@");
    await expect(options(leen)).toHaveText([/Guest observer.*Guest$/, /Mei$/]);
    await leen.keyboard.press("Escape");
    await leen.keyboard.press("Backspace");
    await leen.unroute(membersOfWorkspace);

    // A deleted Task and a person who left still read.
    await leenSends(DELETE_TASK_MUTATION, { id: "refund" });
    const text = texts(leen).last();
    await expect(text.getByTitle("This Task was deleted")).toHaveText("PAY-2 Deleted");
    await mei.close();
    const removed = await fixture.service.fetch(
      `/v1/workspaces/${fixture.workspace.id}/members/${fixture.member.accountId}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${fixture.owner.sessionToken}` } },
    );
    expect(removed.ok).toBe(true);
    await leen.reload();
    await expect(text.getByTitle("Former member")).toHaveText("@Mei");
  } finally {
    await fixture.dispose();
  }
});
