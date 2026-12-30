import { expect, test, type Page } from "@playwright/test";

import {
  EDIT_COMMENT_MUTATION,
  POST_COMMENT_MUTATION,
} from "../../contexts/comments/src/contract.ts";
import { CREATE_TASK_MUTATION, UPDATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import { startProjectAcceptance, type ProjectAcceptance } from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

// What is new for one person: unread Tasks and the `Updates` tab (decision 0215, ADR-0112, ADR-0113).

const CLICK = "Fix Safari pay click";
const APPLE = "Apple Pay on web checkout";
const REFUND = "Refund flow for partial captures";
const TITLES = [CLICK, APPLE, REFUND];

const updatesTab = (page: Page) =>
  page.getByRole("navigation", { name: "Views" }).getByRole("button", { name: /^Updates/ });
const rows = (page: Page) => page.locator('[data-slot="task-row"]');
const row = (page: Page, title: string) => rows(page).filter({ hasText: title });
const isBold = (page: Page, title: string) =>
  page
    .getByText(title, { exact: true })
    .first()
    .evaluate((element) => Number(getComputedStyle(element).fontWeight) >= 600);
const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const newLine = (page: Page) =>
  activity(page).getByRole("separator", { name: "New since you were here" });

function sender(fixture: ProjectAcceptance, { sessionToken }: { readonly sessionToken: string }) {
  const client = createWorkspaceHttpClient({
    workspaceId: fixture.workspace.id,
    serviceOrigin: fixture.service.origin.origin,
    getToken: () => sessionToken,
  });
  return (type: string, payload: Record<string, unknown>) =>
    client.mutate({ mutationId: crypto.randomUUID(), type, payload });
}

/** Everything that a page has stored about the Workspace on this device. */
async function stored(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const found: unknown[] = [];
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.addEventListener("success", () => resolve(request.result));
        request.addEventListener("error", () => reject(new Error("No database.")));
      });
      for (const store of db.objectStoreNames) {
        const request = db.transaction(store).objectStore(store).getAll();
        found.push(
          await new Promise((resolve) => {
            request.addEventListener("success", () => resolve(request.result));
          }),
        );
      }
      db.close();
    }
    return JSON.stringify(found);
  });
}

async function openTasks(page: Page) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await expect(rows(page).first()).toBeVisible();
}

test("what is new is bold everywhere, stands in Updates, and is read by opening it", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const { owner, member } = fixture;
    const leen = sender(fixture, owner);
    const mei = sender(fixture, member);
    for (const [index, title] of TITLES.entries())
      await leen(CREATE_TASK_MUTATION, { id: `task-${String(index)}`, title });
    const guestAccount = await fixture.addGuest();
    const page = await fixture.openOwner();
    const other = await fixture.openOwner();
    const peer = await fixture.openMember();
    const guest = await fixture.openGuest(guestAccount);
    for (const each of [page, other, peer, guest]) await openTasks(each);
    await expect(updatesTab(page)).toHaveText("Updates");
    await updatesTab(page).click();
    await expect(page.getByRole("heading", { name: "Nothing new" })).toBeVisible();
    await captureProjectDesign(page, "web", "DeskTaskList", { state: "updates-empty" }, ["wide"]);
    await page.getByRole("button", { name: "All tasks" }).last().click();

    // Mei comments, assigns a Task and mentions Leen. Leen's own agent writes to him as well.
    for (let index = 0; index < 14; index += 1)
      await leen(POST_COMMENT_MUTATION, {
        id: `old-${String(index)}`,
        subject: { kind: "task", id: "task-0" },
        body: `Earlier note ${String(index)}.`,
      });
    await leen(POST_COMMENT_MUTATION, {
      id: "agent",
      subject: { kind: "task", id: "task-2" },
      body: "Partial refunds now keep the original fee.",
      via: "Codex",
    });
    await mei(UPDATE_TASK_MUTATION, {
      id: "task-1",
      statusId: "status_in_progress",
      assignee: { kind: "member", accountId: owner.accountId },
    });
    await mei(POST_COMMENT_MUTATION, {
      id: "trace",
      subject: { kind: "task", id: "task-0" },
      body: "The WebKit trace shows why.",
    });
    await mei(POST_COMMENT_MUTATION, {
      id: "settled",
      threadId: "trace",
      body: `[@Leen](sigo://member/${owner.accountId}) does that settle it for you?`,
    });

    await expect(updatesTab(page)).toHaveAccessibleName("Updates, 3 new");
    for (const title of TITLES) await expect.poll(() => isBold(page, title)).toBe(true);
    await page.getByRole("radio", { name: "Kanban" }).click();
    for (const title of TITLES) await expect.poll(() => isBold(page, title)).toBe(true);
    await page.getByRole("radio", { name: "List" }).click();

    // The assignment and mention each wait in a card, oldest first.
    const later = page.getByRole("button", { name: "Later" });
    await later.click();
    await later.click();
    await updatesTab(page).click();
    await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Needs you2", "New1"]);
    await expect(rows(page)).toContainText([
      `${CLICK}Mei: @Leen does that settle it for you?`,
      `${APPLE}Mei gave it to you`,
      `${REFUND}Leen via Codex: Partial refunds now keep the original fee.`,
    ]);
    await expect(row(page, CLICK).getByRole("img", { name: "Needs you" })).toBeVisible();
    await expect(page.getByRole("img", { name: "Needs you" })).toHaveCount(2);
    await captureProjectDesign(page, "web", "DeskTaskList", { state: "updates" }, ["wide"]);

    // Mei wrote it and hears nothing. The Guest follows none of it.
    for (const each of [peer, guest]) {
      await expect(row(each, APPLE)).toHaveCount(1);
      await expect(updatesTab(each)).toHaveText("Updates");
      expect(await isBold(each, CLICK)).toBe(false);
    }

    // All is read on both devices, and Undo brings it back to both.
    await expect(updatesTab(other)).toHaveAccessibleName("Updates, 3 new");
    await page.getByRole("button", { name: "Mark all as read" }).click();
    await expect(page.getByRole("heading", { name: "Nothing new" })).toBeVisible();
    await expect(updatesTab(other)).toHaveText("Updates");
    await page.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
    await expect(rows(page)).toHaveCount(3);
    await expect(updatesTab(other)).toHaveAccessibleName("Updates, 3 new");

    // Opening it goes to the first new comment and reads the Task on every device.
    await page.getByRole("link", { name: new RegExp(CLICK) }).click();
    await expect(newLine(page)).toBeInViewport();
    await expect(activity(page).getByText("The WebKit trace shows why.")).toBeInViewport();
    await expect(activity(page).getByText("Earlier note 0.")).not.toBeInViewport();
    await captureProjectDesign(page, "web", "DeskTaskDetail", { state: "comments-unread" }, [
      "wide",
    ]);
    await expect(updatesTab(other)).toHaveAccessibleName("Updates, 2 new");
    await expect.poll(() => isBold(other, CLICK)).toBe(false);
    await page.goBack();
    await expect(updatesTab(page)).toHaveAttribute("aria-current", "page");
    await expect(rows(page)).toHaveCount(2);

    // An edit tells only the person whom it names for the first time, a Guest too.
    await mei(EDIT_COMMENT_MUTATION, {
      id: "trace",
      body: `The WebKit trace shows why, [@Guest](sigo://member/${guestAccount.accountId}).`,
    });
    await expect(updatesTab(guest)).toHaveAccessibleName("Updates, 1 new");
    await updatesTab(guest).click();
    await expect(rows(guest)).toContainText([`${CLICK}Mei: The WebKit trace shows why, @Guest.`]);
    await expect(updatesTab(page)).toHaveAccessibleName("Updates, 2 new");

    // Nothing of it is on the device of another person, live or after a new start.
    for (const again of [false, true]) {
      if (again) {
        await peer.evaluate(async () => {
          for (const { name } of await indexedDB.databases())
            if (name) indexedDB.deleteDatabase(name);
        });
        await peer.reload();
        await expect(rows(peer)).toHaveCount(3);
      }
      const kept = await stored(peer);
      expect(kept).toContain(CLICK);
      for (const word of ['"waiting":{"reason":', "firstCommentId", "through"])
        expect(kept).not.toContain(word);
    }
    expect(await stored(page)).toContain('"waiting":null');
  } finally {
    await fixture.dispose();
  }
});

test("what was read without a connection stays read, and newer things stay new", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const fixture = await startProjectAcceptance(browser);
  try {
    const mei = sender(fixture, fixture.member);
    await sender(fixture, fixture.owner)(CREATE_TASK_MUTATION, { id: "click", title: CLICK });
    const say = (id: string, body: string) =>
      mei(POST_COMMENT_MUTATION, { id, subject: { kind: "task", id: "click" }, body });
    await say("first", "It is WebKit.");
    const page = await fixture.openOwner();
    await openTasks(page);
    await expect(updatesTab(page)).toHaveAccessibleName("Updates, 1 new");
    await page.context().setOffline(true);
    await page.getByRole("link", { name: new RegExp(CLICK) }).click();
    await expect(newLine(page)).toBeVisible();
    await page.goBack();
    await expect(updatesTab(page)).toHaveText("Updates");
    await say("second", "And Chrome.");
    await page.context().setOffline(false);
    await expect(updatesTab(page)).toHaveAccessibleName("Updates, 1 new", { timeout: 20_000 });
    await page.getByRole("link", { name: new RegExp(CLICK) }).click();
    const [line, first, second] = await Promise.all(
      [
        newLine(page),
        activity(page).getByText("It is WebKit."),
        activity(page).getByText("And Chrome."),
      ].map(async (part) => (await part.boundingBox())?.y ?? Number.NaN),
    );
    expect(line).toBeGreaterThan(first ?? Number.NaN);
    expect(line).toBeLessThan(second ?? Number.NaN);
  } finally {
    await fixture.dispose();
  }
});
