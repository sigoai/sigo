import { expect, test, type Page } from "@playwright/test";

import {
  DELETE_COMMENT_MUTATION,
  EDIT_COMMENT_MUTATION,
  POST_COMMENT_MUTATION,
} from "../../contexts/comments/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";

// A session holds only the comments of the Tasks that are open. The device has all of them (ADR-0112).

const OPEN = "Fix Safari pay click";
const CLOSED = "Rename the plans";

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const texts = (page: Page) => activity(page).getByRole("article").locator(".sigo-rich-text");
const field = (page: Page) =>
  activity(page).getByRole("textbox", { name: "Add a comment", exact: true });

async function openTask(page: Page, title: string) {
  await page.getByRole("link", { name: title }).click();
  await expect(page.getByRole("heading", { name: title }).or(field(page)).first()).toBeVisible();
}

async function withTasks(
  browser: Parameters<typeof startProjectAcceptance>[0],
  run: (
    fixture: ProjectAcceptance,
    write: (type: string, payload: Record<string, unknown>) => Promise<unknown>,
  ) => Promise<void>,
) {
  const fixture = await startProjectAcceptance(browser);
  try {
    const write = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    for (const [id, title] of [
      ["open", OPEN],
      ["closed", CLOSED],
    ] as const) {
      await write(CREATE_TASK_MUTATION, { id, title });
      await write(POST_COMMENT_MUTATION, {
        id: `${id}-1`,
        subject: { kind: "task", id: id },
        body: `First: ${id}`,
      });
      await write(POST_COMMENT_MUTATION, {
        id: `${id}-2`,
        subject: { kind: "task", id: id },
        body: `Secret: ${id}`,
      });
    }
    await run(fixture, write);
  } finally {
    await fixture.dispose();
  }
}

/** Everything that the replicas of this device hold. */
function storedText(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const all: unknown[] = [];
    for (const { name = "" } of await indexedDB.databases()) {
      if (!name.startsWith("sigo-workspace-sync:")) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.addEventListener("success", () => resolve(request.result));
        request.addEventListener("error", () => reject(new Error("Cannot open the replica.")));
      });
      for (const store of ["meta", "rows"])
        all.push(
          await new Promise((resolve) => {
            const request = db.transaction(store, "readonly").objectStore(store).getAll();
            request.addEventListener("success", () => resolve(request.result));
          }),
        );
      db.close();
    }
    return JSON.stringify(all);
  });
}

test("what happens to a Task that no tab has open is on the device, and there when it opens", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  await withTasks(browser, async (fixture, write) => {
    const list = await fixture.openOwner();
    await list.getByRole("tab", { name: "Tasks", exact: true }).click();
    await expect(list.getByRole("link", { name: CLOSED })).toBeVisible();
    await expect.poll(() => storedText(list)).toContain("Secret: closed");
    // A second tab of the same person, which follows the first one.
    const tab = await list.context().newPage();
    await tab.goto(list.url());
    await openTask(tab, OPEN);
    await expect(texts(tab)).toHaveText(["First: open", "Secret: open"]);

    await write(POST_COMMENT_MUTATION, {
      id: "open-3",
      subject: { kind: "task", id: "open" },
      body: "Live",
    });
    await write(POST_COMMENT_MUTATION, {
      id: "closed-3",
      subject: { kind: "task", id: "closed" },
      body: "Later",
    });
    await write(EDIT_COMMENT_MUTATION, { id: "closed-1", body: "Edited: closed" });
    await write(DELETE_COMMENT_MUTATION, { id: "closed-2" });
    await expect(texts(tab)).toHaveText(["First: open", "Secret: open", "Live"]);
    await expect.poll(() => storedText(list)).toContain("Later");
    await expect.poll(() => storedText(list)).not.toMatch(/Secret: closed|First: closed/);

    // Offline, both tabs read it, and what one of them writes shows in the other.
    await list.context().setOffline(true);
    await tab.goBack();
    for (const page of [list, tab]) {
      await openTask(page, CLOSED);
      await expect(texts(page)).toHaveText(["Edited: closed", "Later"]);
    }
    await field(tab).click();
    await expect(field(tab)).toBeFocused();
    await tab.keyboard.type("From the train");
    await tab.keyboard.press(`${projectMod}+Enter`);
    for (const page of [list, tab])
      await expect(texts(page)).toHaveText(["Edited: closed", "Later", "From the train"]);

    // Back and forth.
    await list.goBack();
    await openTask(list, OPEN);
    await expect(texts(list)).toHaveText(["First: open", "Secret: open", "Live"]);
    await list.goBack();
    await openTask(list, CLOSED);
    await expect(texts(list)).toHaveText(["Edited: closed", "Later", "From the train"]);

    await list.context().setOffline(false);
    const mei = await fixture.openMember();
    await mei.getByRole("tab", { name: "Tasks", exact: true }).click();
    await openTask(mei, CLOSED);
    await expect(texts(mei)).toHaveText(["Edited: closed", "Later", "From the train"]);
  });
});

test("comments work on a device whose storage is full", async ({ browser }) => {
  test.setTimeout(180_000);
  await withTasks(browser, async (fixture, write) => {
    const mei = await fixture.openMember();
    await mei.context().addInitScript(() => {
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function put(...args) {
        if (this.name === "meta" || this.name === "rows")
          throw new DOMException("Full", "QuotaExceededError");
        return original.apply(this, args);
      };
    });
    await mei.evaluate(async () => {
      for (const { name = "" } of await indexedDB.databases())
        if (name.startsWith("sigo-workspace-sync:")) indexedDB.deleteDatabase(name);
    });
    await mei.reload();
    await mei.getByRole("tab", { name: "Tasks", exact: true }).click();
    await openTask(mei, OPEN);
    await expect(texts(mei)).toHaveText(["First: open", "Secret: open"]);
    await write(POST_COMMENT_MUTATION, {
      id: "closed-3",
      subject: { kind: "task", id: "closed" },
      body: "Later",
    });
    await write(DELETE_COMMENT_MUTATION, { id: "closed-2" });
    await field(mei).click();
    await expect(field(mei)).toBeFocused();
    await mei.keyboard.type("Still works");
    await mei.keyboard.press(`${projectMod}+Enter`);
    await expect(texts(mei)).toHaveText(["First: open", "Secret: open", "Still works"]);
    await mei.goBack();
    await openTask(mei, CLOSED);
    await expect(texts(mei)).toHaveText(["First: closed", "Later"]);

    const leen = await fixture.openOwner();
    await leen.getByRole("tab", { name: "Tasks", exact: true }).click();
    await openTask(leen, OPEN);
    await expect(texts(leen)).toHaveText(["First: open", "Secret: open", "Still works"]);
  });
});
