import { expect, test, type Page } from "@playwright/test";

import {
  POST_COMMENT_MUTATION,
  SET_COMMENT_THREAD_RESOLUTION_MUTATION,
} from "../../contexts/comments/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  projectMod,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";
import { captureProjectDesign } from "./project-design-shots.ts";

// Links to a comment, and comments that arrive while one reads (TaskActivity and DeskTaskDetail boards,
// decision 0215, ADR-0112).

const TASK_ID = "pay-click";
const TITLE = "Fix Safari pay click";
const COMMENTS = 24;

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const comments = (page: Page) => activity(page).getByRole("article");
const comment = (page: Page, text: string) => comments(page).filter({ hasText: text });
const news = (page: Page) => page.getByRole("button", { name: /new comments?$/ });

function mutateAs(fixture: ProjectAcceptance, sessionToken: string) {
  const client = createWorkspaceHttpClient({
    workspaceId: fixture.workspace.id,
    serviceOrigin: fixture.service.origin.origin,
    getToken: () => sessionToken,
  });
  return (type: string, payload: Record<string, unknown>) =>
    client.mutate({ mutationId: crypto.randomUUID(), type, payload });
}

async function start(browser: Parameters<typeof startProjectAcceptance>[0]) {
  const fixture = await startProjectAcceptance(browser);
  try {
    const mei = mutateAs(fixture, fixture.member.sessionToken);
    await mei(CREATE_TASK_MUTATION, { id: TASK_ID, title: TITLE });
    for (let index = 1; index <= COMMENTS; index += 1)
      await mei(POST_COMMENT_MUTATION, {
        id: `said-${index}`,
        subject: { kind: "task", id: TASK_ID },
        body:
          index === 12
            ? Array.from({ length: 30 }, (_, line) => `Report line ${line}.`).join("\n\n")
            : `Finding number ${index}.`,
      });
  } catch (error) {
    await fixture.dispose();
    throw error;
  }
  return { fixture, leen: mutateAs(fixture, fixture.owner.sessionToken) };
}

/** What the page puts on the clipboard, without the permission of a real one. */
async function recordClipboard(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          document.documentElement.dataset.copied = text;
        },
      },
    });
  });
}

async function openTask(page: Page) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name: new RegExp(TITLE) }).click();
  await expect(comments(page).first()).toBeVisible();
}

async function openMenu(page: Page, text: string) {
  await comment(page, text).hover();
  await comment(page, text)
    .getByRole("button", { name: /^More actions/ })
    .click();
}

test("a copied link leads another person to the comment, also under an old address", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { fixture } = await start(browser);
  try {
    const [mei, guest] = await Promise.all([fixture.openMember(), fixture.openGuest()]);
    await openTask(mei);
    await recordClipboard(mei);
    await openMenu(mei, "Report line 0.");
    await mei.getByRole("menuitem", { name: "Copy link" }).click();
    await expect(mei.getByText("Copied link to the comment")).toBeVisible();
    const link = (await mei.locator("html").getAttribute("data-copied")) ?? "";
    expect(new URL(link).searchParams.get("task")).toBe("PAY-1");

    // The Service of the test is not the usual one, so the link names it for the guest too.
    await guest.goto(link);
    const target = comment(guest, "Report line 0.");
    await expect(target).toBeFocused();
    await expect(target).toBeInViewport();
    await expect(target).toHaveAttribute("data-lit");
    // Without motion the light is there at once, and goes.
    expect(await target.evaluate((box) => getComputedStyle(box).animationName)).toBe("none");
    expect(await target.evaluate((box) => getComputedStyle(box).backgroundColor)).not.toBe(
      "rgba(0, 0, 0, 0)",
    );
    await expect(target.getByRole("button", { name: "Show less" })).toBeAttached();
    await expect(target).not.toHaveAttribute("data-lit");

    // Somebody resolves a thread, and a link leads to a reply that its fold hides.
    const leen = mutateAs(fixture, fixture.owner.sessionToken);
    await leen(POST_COMMENT_MUTATION, {
      id: "answer",
      threadId: "said-3",
      body: "Hidden in the fold.",
    });
    await leen(SET_COMMENT_THREAD_RESOLUTION_MUTATION, {
      threadId: "said-3",
      resolution: { conclusionId: null },
    });
    const folded = new URL(link);
    folded.searchParams.set("taskComment", "answer");
    await guest.goto(folded.href);
    await expect(comment(guest, "Hidden in the fold.")).toBeFocused();
    await expect(comment(guest, "Hidden in the fold.")).toBeInViewport();
    await expect(activity(guest).getByRole("button", { name: /^Resolved by Leen/ })).toBeVisible();

    // The Workspace gets another key, and the link is opened with the old one and an id that is gone.
    const renamed = await fixture.service.fetch(`/v1/workspaces/${fixture.workspace.id}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${fixture.owner.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ key: "SHOP", version: fixture.workspace.version }),
    });
    expect(renamed.status).toBe(200);
    const stale = new URL(link);
    for (const workspaceId of [fixture.workspace.id, "00000000-0000-7000-8000-000000000000"]) {
      stale.searchParams.set("workspaces", workspaceId);
      await guest.goto(stale.href);
      await expect(guest).toHaveURL(
        (url) =>
          url.searchParams.get("workspaces") === fixture.workspace.id &&
          url.searchParams.get("task") === "SHOP-1" &&
          url.searchParams.get("taskComment") === "said-12",
      );
      await expect(target).toBeInViewport();
      await expect(target).toBeFocused();
    }

    // Another Task, or the list, has nothing to do with the comment.
    await guest
      .getByRole("navigation", { name: "Breadcrumb" })
      .getByRole("button", { name: "Payments" })
      .click();
    await expect(guest).toHaveURL((url) => !url.searchParams.has("taskComment"));

    stale.searchParams.set("taskComment", "said-900");
    await guest.goto(stale.href);
    await expect(guest.getByText("This comment was deleted")).toBeVisible();
    await expect(guest.getByRole("heading", { level: 1, name: TITLE })).toBeInViewport();
  } finally {
    await fixture.dispose();
  }
});

test("new comments wait below without moving the page, and unsent ones have no link", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const { fixture, leen } = await start(browser);
  try {
    const mei = await fixture.openMember();
    await openTask(mei);
    await expect(comments(mei)).toHaveCount(COMMENTS);
    const title = mei.getByRole("heading", { level: 1, name: TITLE });
    const before = await title.boundingBox();
    await leen(POST_COMMENT_MUTATION, {
      id: "news-1",
      subject: { kind: "task", id: TASK_ID },
      body: "Good. I will ship it.",
    });
    await expect(news(mei)).toHaveText("1 new comment");
    await leen(POST_COMMENT_MUTATION, {
      id: "news-2",
      threadId: "news-1",
      body: "Shipped.",
    });
    await expect(news(mei)).toHaveText("2 new comments");
    expect(await title.boundingBox()).toEqual(before);
    await captureProjectDesign(mei, "web", "DeskTaskDetail", { state: "comment-arrived" }, [
      "wide",
    ]);

    await news(mei).click();
    await expect(comment(mei, "Good. I will ship it.")).toBeFocused();
    await expect(comment(mei, "Good. I will ship it.")).toBeInViewport();
    await expect(comment(mei, "Shipped.")).toBeInViewport();
    await expect(news(mei)).toHaveCount(0);

    await mei.context().setOffline(true);
    await activity(mei).getByRole("textbox", { name: "Add a comment" }).click();
    await mei.keyboard.type("Written on the train");
    await mei.keyboard.press(`${projectMod}+Enter`);
    await openMenu(mei, "Written on the train");
    await expect(mei.getByRole("menuitem", { name: "Copy text" })).toBeVisible();
    await expect(mei.getByRole("menuitem", { name: "Copy link" })).toHaveCount(0);
    await mei.keyboard.press("Escape");
    await mei.context().setOffline(false);
    await expect(activity(mei).getByText("Sends when you are online")).toHaveCount(0);
    await openMenu(mei, "Written on the train");
    await expect(mei.getByRole("menuitem", { name: "Copy link" })).toBeVisible();
    await expect(news(mei)).toHaveCount(0);
  } finally {
    await fixture.dispose();
  }
});

/** Everything that the databases of this browser hold. */
function storedText(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const done = <T>(request: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        request.addEventListener("success", () => resolve(request.result));
        request.addEventListener("error", () => reject(new Error("Cannot read a database.")));
      });
    const all: unknown[] = [];
    for (const { name = "" } of await indexedDB.databases()) {
      const db = await done(indexedDB.open(name));
      for (const store of db.objectStoreNames)
        all.push(await done(db.transaction(store).objectStore(store).getAll()));
      db.close();
    }
    return JSON.stringify(all);
  });
}

test("a link to a deleted comment leads to what is left of its thread", async ({ browser }) => {
  test.setTimeout(180_000);
  const { fixture, leen } = await start(browser);
  try {
    await leen(POST_COMMENT_MUTATION, {
      id: "answer",
      threadId: "said-20",
      body: "A secret by mistake.",
    });
    const [owner, guest] = await Promise.all([fixture.openOwner(), fixture.openGuest()]);
    await Promise.all([openTask(owner), openTask(guest)]);
    await expect.poll(() => storedText(guest)).toContain("A secret by mistake.");
    await recordClipboard(owner);
    const copied = async (text: string) => {
      await openMenu(owner, text);
      await owner.getByRole("menuitem", { name: "Copy link" }).click();
      await expect(owner.locator("html")).toHaveAttribute("data-copied", /./);
      const link = (await owner.locator("html").getAttribute("data-copied")) ?? "";
      await owner.evaluate(() => delete document.documentElement.dataset.copied);
      return link;
    };
    const remove = async (text: string) => {
      await openMenu(owner, text);
      await owner.getByRole("menuitem", { name: "Delete" }).click();
      await expect(comment(owner, text)).toHaveCount(0);
    };
    const gone = guest.getByText("This comment was deleted");

    // The reply is gone from the replica, and its thread is still there.
    const reply = await copied("A secret by mistake.");
    await remove("A secret by mistake.");
    await expect(comment(guest, "A secret by mistake.")).toHaveCount(0);
    await expect.poll(() => storedText(guest)).not.toContain("A secret by mistake.");
    await guest.goto(reply);
    await expect(gone).toBeVisible();
    await expect(comment(guest, "Finding number 20.")).toBeFocused();
    await expect(comment(guest, "Finding number 20.")).toBeInViewport();

    // The first comment keeps its place while somebody answered it.
    await leen(POST_COMMENT_MUTATION, { id: "ok", threadId: "said-20", body: "Seen." });
    await expect(comment(owner, "Seen.")).toBeVisible();
    const opening = await copied("Finding number 20.");
    await remove("Finding number 20.");
    await guest.goto(opening);
    const place = activity(guest).locator('[data-slot="task-comment-deleted"]');
    await expect(place).toBeInViewport();
    await expect(place).toBeFocused();
    await expect(gone).toHaveCount(0);

    // Nothing is left of the thread.
    await remove("Seen.");
    await expect(place).toHaveCount(0);
    for (const link of [reply, opening]) {
      await guest.goto(link);
      await expect(gone).toBeVisible();
      await expect(guest.getByRole("heading", { level: 1, name: TITLE })).toBeInViewport();
    }
  } finally {
    await fixture.dispose();
  }
});
