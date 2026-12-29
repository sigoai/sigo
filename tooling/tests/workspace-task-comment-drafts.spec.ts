import { expect, test, type Page } from "@playwright/test";

import { POST_COMMENT_MUTATION } from "../../contexts/comments/src/contract.ts";
import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_MUTATION,
  RESTORE_TASK_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

// What a person writes on a Task is never lost (decision 0215, ADR-0112): half-written text stays on the device, and
// text that the Service refuses comes back to its field.

const TASK_ID = "pay-click";
const TITLE = "Fix Safari pay click";
const REPLY = "Leave a reply\u2026";
const NOT_POSTED = "Your comment was not posted";

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const comments = (page: Page) => activity(page).getByRole("article");
const field = (page: Page, name = "Add a comment") =>
  activity(page).getByRole("textbox", { name, exact: true });
const lines = (page: Page, name?: string) => field(page, name).locator("p");
const storedDrafts = (page: Page) =>
  page.evaluate(() =>
    Object.entries(localStorage)
      .filter(([key]) => key.startsWith("sigo:task-comment-drafts:"))
      .map(([, value]) => value),
  );

function writer(fixture: ProjectAcceptance, { sessionToken }: { readonly sessionToken: string }) {
  const client = createWorkspaceHttpClient({
    workspaceId: fixture.workspace.id,
    serviceOrigin: fixture.service.origin.origin,
    getToken: () => sessionToken,
  });
  return (type: string, payload: Record<string, unknown>) =>
    client.mutate({ mutationId: crypto.randomUUID(), type, payload });
}

async function withTasks(
  browser: Parameters<typeof startProjectAcceptance>[0],
  run: (fixture: ProjectAcceptance, mei: ReturnType<typeof writer>) => Promise<void>,
) {
  const fixture = await startProjectAcceptance(browser);
  try {
    const mei = writer(fixture, fixture.member);
    await mei(CREATE_TASK_MUTATION, { id: TASK_ID, title: TITLE });
    await mei(CREATE_TASK_MUTATION, { id: "refunds", title: "Refund flow" });
    await mei(POST_COMMENT_MUTATION, {
      id: "first",
      subject: { kind: "task", id: TASK_ID },
      body: "Only Safari 17 is affected.",
    });
    await run(fixture, mei);
  } finally {
    await fixture.dispose();
  }
}

async function openTask(page: Page, title = TITLE) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name: title }).click();
  await expect(field(page)).toBeVisible();
}

async function write(page: Page, text: string, name?: string) {
  await field(page, name).click();
  await page.keyboard.type(text);
}

const post = (page: Page) => page.keyboard.press(`${projectMod}+Enter`);

test("every field keeps its own draft until it is posted", async ({ browser }) => {
  test.setTimeout(180_000);
  await withTasks(browser, async (fixture) => {
    const page = await fixture.openMember();
    await openTask(page);
    await write(page, "On the Task");
    await activity(page).getByRole("button", { name: REPLY }).click();
    await expect(field(page, REPLY)).toBeFocused();
    await page.keyboard.type("To the thread");

    await page.goBack();
    await openTask(page, "Refund flow");
    await expect(field(page)).toHaveText("");
    await write(page, "About refunds");
    await page.goBack();
    await openTask(page);
    await expect(field(page)).toHaveText("On the Task");
    await expect(field(page, REPLY)).toHaveText("To the thread");

    // Another start of the app, on the same device.
    const url = page.url();
    const context = page.context();
    await page.close();
    const restarted = await context.newPage();
    await restarted.goto(url);
    await expect(field(restarted)).toHaveText("On the Task");
    await expect(field(restarted, REPLY)).toHaveText("To the thread");

    await field(restarted).click();
    await post(restarted);
    await expect(comments(restarted).last()).toContainText("On the Task");
    await restarted.reload();
    await expect(comments(restarted)).toHaveCount(2);
    await expect(field(restarted)).toHaveText("");
    await expect(field(restarted, REPLY)).toHaveText("To the thread");

    // Losing the Workspace takes the texts off the device.
    expect(await storedDrafts(restarted)).toHaveLength(1);
    const removed = await fixture.service.fetch(
      `/v1/workspaces/${fixture.workspace.id}/members/${fixture.member.accountId}`,
      { method: "DELETE", headers: { Authorization: `Bearer ${fixture.owner.sessionToken}` } },
    );
    expect(removed.status).toBeLessThan(300);
    await expect.poll(() => storedDrafts(restarted), { timeout: 20_000 }).toEqual([]);
  });
});

test("a Task that is deleted while people write on it gives every text back", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  await withTasks(browser, async (fixture, mei) => {
    const [leen, guest] = await Promise.all([fixture.openOwner(), fixture.openGuest()]);
    await Promise.all([openTask(leen), openTask(guest)]);
    await write(guest, "I will test it on an iPad this afternoon.");

    // Leen writes without a connection, and goes on writing.
    await leen.context().setOffline(true);
    await write(leen, "First from the train");
    await post(leen);
    await leen.keyboard.type("Second from the train");
    await post(leen);
    await expect(comments(leen)).toHaveCount(3);
    await leen.keyboard.type("Not finished");
    await mei(DELETE_TASK_MUTATION, { id: TASK_ID });

    await expect(guest.getByRole("heading", { name: "PAY-1 was deleted" })).toBeVisible();
    const unsent = guest.getByRole("region", { name: NOT_POSTED });
    await expect(unsent).toContainText("I will test it on an iPad this afternoon.");
    await expect(guest.getByRole("button", { name: "All Tasks" })).toBeVisible();
    await captureProjectDesign(guest, "web", "DeskTaskDetail", { state: "deleted-comment" }, [
      "wide",
    ]);
    await guest.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await unsent.getByRole("button", { name: "Copy text" }).click();
    await expect(unsent.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await guest.evaluate(() => navigator.clipboard.readText())).toBe(
      "I will test it on an iPad this afternoon.",
    );

    await leen.context().setOffline(false);
    await expect(leen.getByRole("heading", { name: "PAY-1 was deleted" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(leen.getByRole("region", { name: NOT_POSTED }).locator("p")).toHaveText([
      "First from the train",
      "Second from the train",
      "Not finished",
    ]);

    // The Task comes back with what was written on it.
    await mei(RESTORE_TASK_MUTATION, { id: TASK_ID });
    await expect(field(guest)).toHaveText("I will test it on an iPad this afternoon.");
    await expect(lines(leen)).toHaveText([
      "First from the train",
      "Second from the train",
      "Not finished",
    ]);
    await expect(comments(leen)).toHaveCount(1);
    await expect(activity(leen).getByRole("alert")).toHaveText(
      "Not posted. The Task was deleted. Your text is still here.",
    );
    await expect(activity(leen).getByRole("button", { name: "Retry" })).toHaveCount(0);
    await field(leen).click();
    await post(leen);
    await expect(comments(guest)).toHaveCount(2);
    await expect(comments(guest).last()).toContainText("Not finished");
    await expect(field(leen)).toHaveText("");
    await expect(activity(leen).getByRole("alert")).toHaveCount(0);
  });
});

test("a comment that an older version left behind comes back to its field once", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  await withTasks(browser, async (fixture) => {
    const page = await fixture.openMember();
    await openTask(page);
    const url = page.url();
    const context = page.context();
    await context.setOffline(true);
    await write(page, "Written before the update");
    await post(page);
    await expect(comments(page).last()).toContainText("Written before the update");
    await write(page, "Typed since");

    // The outbox as a version of Sigo with another sync contract leaves it.
    const aged = await page.evaluate(async () => {
      const answer = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve, reject) => {
          request.addEventListener("success", () => resolve(request.result));
          request.addEventListener("error", () => reject(request.error ?? new Error("IndexedDB")));
        });
      const find = async (): Promise<number> => {
        let changed = 0;
        for (const { name } of await indexedDB.databases()) {
          if (!name) continue;
          const db = await answer(indexedDB.open(name));
          for (const storeName of db.objectStoreNames) {
            const store = db.transaction(storeName, "readwrite").objectStore(storeName);
            const [keys, values] = await Promise.all([
              answer(store.getAllKeys()),
              answer(store.getAll()),
            ]);
            for (const [index, value] of values.entries()) {
              const text = JSON.stringify(value);
              if (!text.includes("comments.post")) continue;
              const next = JSON.parse(
                text.replaceAll(/(\\*"contractVersion\\*":)\d+/g, "$12"),
              ) as unknown;
              if (JSON.stringify(next) === text) continue;
              await answer(store.keyPath === null ? store.put(next, keys[index]) : store.put(next));
              changed += 1;
            }
          }
          db.close();
        }
        return changed;
      };
      return find();
    });
    expect(aged).toBe(1);
    await page.close();
    await context.setOffline(false);

    // Two tabs start at the same time and share one draft.
    const tabs = await Promise.all([context.newPage(), context.newPage()]);
    await Promise.all(tabs.map((tab) => tab.goto(url)));
    for (const tab of tabs) {
      await expect(lines(tab)).toHaveText(["Written before the update", "Typed since"]);
      await expect(activity(tab).getByRole("alert")).toHaveText(
        "Not posted. It was written before Sigo was updated. Your text is still here.",
      );
      await expect(comments(tab)).toHaveCount(1);
      await expect(tab.getByText("A change was not synced")).toHaveCount(0);
    }
    await tabs[0].reload();
    await expect(lines(tabs[0])).toHaveText(["Written before the update", "Typed since"]);
  });
});
