import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, expect, test, type Page } from "@playwright/test";

import {
  CREATE_TASK_MUTATION,
  DELETE_TASK_COMMENT_MUTATION,
  EDIT_TASK_COMMENT_MUTATION,
  POST_TASK_COMMENT_MUTATION,
  RESTORE_TASK_COMMENT_MUTATION,
  SET_TASK_COMMENT_REACTION_MUTATION,
  SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION,
  SET_TASK_FOLLOWING_MUTATION,
} from "../../contexts/tasks/src/contract.ts";
import { createWorkspaceHttpClient } from "../../contexts/workspaces/src/client.ts";
import {
  projectMod,
  projectViewport,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";

// The first stage of Task comments as a whole (decision 0215, ADR-0112): people talk, offline and across restarts, in
// every role and after an update. The parts have specs of their own beside this one.

const TITLE = "Fix Safari pay click";
const REPLY = "Leave a reply\u2026";

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const comments = (page: Page) => activity(page).getByRole("article");
const texts = (page: Page) => comments(page).locator(".sigo-rich-text");
const button = (page: Page, name: string | RegExp) => activity(page).getByRole("button", { name });
const field = (page: Page, name = "Add a comment") =>
  activity(page).getByRole("textbox", { name, exact: true });
const online = (page: Page) =>
  expect(page.locator('[data-slot="workspace-offline-status"]')).toHaveCount(0, {
    timeout: 20_000,
  });

async function openTask(page: Page) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name: TITLE }).click();
  await expect(field(page)).toBeVisible();
}

async function comment(page: Page, text: string) {
  await field(page).click();
  await page.keyboard.type(text);
  await page.keyboard.press(`${projectMod}+Enter`);
  await expect(texts(page).filter({ hasText: text })).toHaveCount(1);
}

/** Replies to the first thread that is open. Its field stays after a reply. */
async function reply(page: Page, text: string) {
  await button(page, REPLY).or(field(page, REPLY)).first().click();
  await expect(field(page, REPLY)).toBeFocused();
  await page.keyboard.type(text);
  await page.keyboard.press(`${projectMod}+Enter`);
  await expect(texts(page).filter({ hasText: text })).toHaveCount(1);
}

async function openMenu(page: Page, text: string) {
  // While a menu closes, the page behind it is still hidden from assistive technology.
  await expect(page.getByRole("menu")).toHaveCount(0);
  const said = comments(page).filter({ hasText: text });
  await said.hover();
  await said.getByRole("button", { name: /^More actions/ }).click();
  await expect(page.getByRole("menuitem").first()).toBeVisible();
}

async function choose(page: Page, text: string, item: string) {
  await openMenu(page, text);
  await page.getByRole("menuitem", { name: item, exact: true }).click();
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

async function withTask(
  browser: Parameters<typeof startProjectAcceptance>[0],
  run: (fixture: ProjectAcceptance) => Promise<void>,
) {
  const fixture = await startProjectAcceptance(browser);
  try {
    await sender(fixture, fixture.owner)(CREATE_TASK_MUTATION, { id: "pay-click", title: TITLE });
    await run(fixture);
  } finally {
    await fixture.dispose();
  }
}

test("two people talk about a Task from the first word to the end", async ({ browser }) => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(tmpdir(), "sigo-comments-"));
  try {
    await withTask(browser, async (fixture) => {
      const start = async () => {
        const context = await chromium.launchPersistentContext(profile, {
          viewport: projectViewport,
          reducedMotion: "reduce",
        });
        const page = await fixture.signInOwner(context);
        await openTask(page);
        return { context, page };
      };
      let { context, page: leen } = await start();
      const mei = await fixture.openMember();
      await openTask(mei);

      // They talk.
      await comment(mei, "Only Safari 17 is affected.");
      await expect(texts(leen)).toHaveText(["Only Safari 17 is affected."]);
      await reply(leen, "Confirmed on 17.2.");
      await expect(comments(mei).last()).toHaveAccessibleName("Comment by Leen");
      await expect(texts(mei)).toHaveText(["Only Safari 17 is affected.", "Confirmed on 17.2."]);

      // One goes offline and writes on. It arrives once.
      await context.setOffline(true);
      await reply(leen, "17.1 is fine.");
      await expect(comments(leen).last().locator("time")).toHaveText("Sends when you are online");
      await expect(texts(mei)).toHaveCount(2);
      await context.setOffline(false);
      await expect(texts(mei)).toHaveText(
        ["Only Safari 17 is affected.", "Confirmed on 17.2.", "17.1 is fine."],
        { timeout: 20_000 },
      );
      await online(leen);

      // The Task is deleted under the next one, so it is refused. The words stay, also when the Task is back.
      await context.setOffline(true);
      await comment(leen, "I will test it on an iPad.");
      await leen.keyboard.type("Or on a Mac");
      await mei.getByRole("button", { name: "More actions", exact: true }).click();
      await mei.getByRole("menuitem", { name: /^Delete Task/ }).click();
      await expect(mei.locator('[data-slot="task-toast"]')).toContainText("deleted");
      await context.setOffline(false);
      const unsent = leen.getByRole("region", { name: "Your comment was not posted" });
      await expect(unsent.locator("p")).toHaveText(["I will test it on an iPad.", "Or on a Mac"], {
        timeout: 20_000,
      });
      await mei.locator('[data-slot="task-toast"]').getByRole("button", { name: /^Undo/ }).click();
      await expect(field(leen).locator("p")).toHaveText([
        "I will test it on an iPad.",
        "Or on a Mac",
      ]);
      await expect(activity(leen).getByRole("alert")).toHaveText(
        "Not posted. The Task was deleted. Your text is still here.",
      );
      await field(leen).click();
      await leen.keyboard.press(`${projectMod}+Enter`);
      await openTask(mei);
      await expect(texts(mei).last()).toContainText("I will test it on an iPad.");

      // The first comment goes. Its place stays, and so do the replies.
      await choose(mei, "Only Safari 17 is affected.", "Delete");
      for (const page of [mei, leen]) {
        await expect(activity(page).getByText("Comment deleted", { exact: true })).toBeVisible();
        await expect(texts(page).first()).toHaveText("Confirmed on 17.2.");
      }

      // They settle it, and a reply opens it again.
      await choose(leen, "17.1 is fine.", "Resolve with this reply");
      for (const page of [mei, leen])
        await expect(comments(page).filter({ hasText: "17.1 is fine." })).toContainText(
          "Conclusion",
        );
      await expect(texts(leen).filter({ hasText: "Confirmed on 17.2." })).toHaveCount(0);
      await mei.reload();
      await button(mei, /more repl/).click();
      await reply(mei, "It fails for me on 17.1.");
      for (const page of [mei, leen]) {
        await expect(texts(page).filter({ hasText: "Confirmed on 17.2." })).toHaveCount(1);
        await expect(activity(page).getByText("Conclusion", { exact: true })).toHaveCount(0);
      }

      // Half a thought survives the end of the app.
      await field(leen).click();
      await leen.keyboard.type("Half a thought");
      await context.close();
      ({ context, page: leen } = await start());
      await expect(field(leen)).toHaveText("Half a thought");
      await expect(texts(leen).filter({ hasText: "It fails for me on 17.1." })).toHaveCount(1);
      await context.close();
    });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

/** What a role finds in the menu of a comment, and what the Service does when it is asked all the same. */
const OWN = ["Edit", "Copy link", "Copy text", "Resolve thread", "Delete"];
const OTHERS = OWN.filter((item) => item !== "Edit" && item !== "Delete");

test("a Guest, a Member and the Owner each do what their role may, and no more", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await withTask(browser, async (fixture) => {
    const guest = await fixture.addGuest();
    const person = (
      name: string,
      account: { readonly sessionToken: string },
      page: Page,
      others: readonly string[],
    ) => ({ name, page, others, send: sender(fixture, account) });
    const people = [
      person("guest", guest, await fixture.openGuest(guest), OTHERS),
      person("member", fixture.member, await fixture.openMember(), OTHERS),
      person("owner", fixture.owner, await fixture.openOwner(), [...OTHERS, "Delete"]),
    ];

    const said = (name: string) => `Said by the ${name}`;
    for (const { name, page } of people) {
      await openTask(page);
      await activity(page)
        .locator('input[type="file"]')
        .setInputFiles({
          name: `${name}.zip`,
          mimeType: "application/zip",
          buffer: Buffer.from(name),
        });
      await expect(button(page, `Remove ${name}.zip`)).toBeVisible();
      await expect(activity(page).getByRole("progressbar")).toHaveCount(0);
      await comment(page, said(name));
      // Whoever writes follows the Task, and may stop.
      await button(page, "Following").click();
      await expect(button(page, /^Follow$/)).toBeVisible();
    }
    for (const { name, page, others } of people) {
      for (const { name: author } of people) {
        const download = page.waitForEvent("download");
        await button(page, `Download ${author}.zip`).click();
        expect(readFileSync(await (await download).path(), "utf8")).toBe(author);
        await openMenu(page, said(author));
        await expect(page.getByRole("menuitem")).toHaveText(author === name ? OWN : others);
        await page.keyboard.press("Escape");
      }
      // Whatever the role: react, reply, edit, resolve and reopen, delete and take it back.
      const owners = comments(page).filter({ hasText: said("owner") });
      await owners.hover();
      await owners.getByRole("button", { name: /^React to/ }).click();
      await page.getByRole("menuitemcheckbox", { name: "Thumbs up" }).click();
      await expect(owners.getByRole("button", { name: /^👍.*You$/ })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await reply(page, `Answer of the ${name}`);
      // Name somebody.
      await field(page).click();
      await page.keyboard.type(`The ${name} asks @`);
      const other = page.getByRole("option").first();
      await expect(other).toBeVisible();
      const chosen = (await other.locator(".truncate").textContent()) ?? "";
      await page.keyboard.press("Enter");
      await page.keyboard.press(`${projectMod}+Enter`);
      await expect(texts(page).filter({ hasText: `The ${name} asks @${chosen}` })).toHaveCount(1);
      await choose(page, `Answer of the ${name}`, "Edit");
      await expect(field(page, "Edit comment")).toBeFocused();
      await page.keyboard.type(", changed");
      await page.keyboard.press(`${projectMod}+Enter`);
      const changed = texts(page).filter({ hasText: `Answer of the ${name}, changed` });
      await expect(changed).toHaveCount(1);
      await choose(page, said("owner"), "Resolve thread");
      await button(page, /^.*Resolved/).click();
      await choose(page, said("owner"), "Reopen thread");
      await choose(page, `Answer of the ${name}, changed`, "Delete");
      await expect(changed).toHaveCount(0);
      await page.keyboard.press(`${projectMod}+z`);
      await expect(changed).toHaveCount(1);
      await online(page);
    }
    // Only the Owner takes away what somebody else said.
    const owner = people[2]!;
    await choose(owner.page, said("guest"), "Delete");
    for (const { page } of people) await expect(page.getByText(said("guest"))).toHaveCount(0);
    // A Guest talks about a Task and changes nothing else of it.
    const [{ page: guestPage }] = people as [(typeof people)[number]];
    await expect(guestPage.getByRole("button", { name: "New Task" })).toHaveCount(0);
    await expect(owner.page.getByRole("button", { name: "New Task" })).toBeVisible();

    // The Service holds the same line for whoever does not use the app.
    const answer = (work: Promise<unknown>) =>
      work.then(
        () => "done",
        (error: unknown) =>
          typeof error === "object" && error && "code" in error ? error.code : error,
      );
    for (const { name, send } of people) {
      const post = (id: string, by = send) =>
        by(POST_TASK_COMMENT_MUTATION, { id, taskId: "pay-click", body: `Post ${id}` });
      const mine = `mine-${name}`;
      const theirs = `theirs-${name}`;
      const other = people.find((one) => one.name !== name)!;
      await post(theirs, other.send);
      const results = {
        post: await answer(post(mine)),
        reply: await answer(
          send(POST_TASK_COMMENT_MUTATION, { id: `r-${name}`, threadId: theirs, body: "Reply" }),
        ),
        editMine: await answer(send(EDIT_TASK_COMMENT_MUTATION, { id: mine, body: "Better" })),
        editTheirs: await answer(send(EDIT_TASK_COMMENT_MUTATION, { id: theirs, body: "Worse" })),
        react: await answer(
          send(SET_TASK_COMMENT_REACTION_MUTATION, {
            commentId: theirs,
            emoji: "👍",
            reacted: true,
          }),
        ),
        reactWithText: await answer(
          send(SET_TASK_COMMENT_REACTION_MUTATION, {
            commentId: theirs,
            emoji: "ok",
            reacted: true,
          }),
        ),
        resolve: await answer(
          send(SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION, {
            threadId: theirs,
            resolution: { conclusionId: null },
          }),
        ),
        reopen: await answer(
          send(SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION, { threadId: theirs, resolution: null }),
        ),
        deleteMine: await answer(send(DELETE_TASK_COMMENT_MUTATION, { id: mine })),
        restoreMine: await answer(send(RESTORE_TASK_COMMENT_MUTATION, { id: mine })),
        deleteTheirs: await answer(send(DELETE_TASK_COMMENT_MUTATION, { id: theirs })),
        follow: await answer(
          send(SET_TASK_FOLLOWING_MUTATION, { taskId: "pay-click", following: true }),
        ),
        createTask: await answer(send(CREATE_TASK_MUTATION, { id: `t-${name}`, title: "A Task" })),
      };
      expect(results, name).toEqual({
        post: "done",
        reply: "done",
        editMine: "done",
        editTheirs: "FORBIDDEN",
        react: "done",
        reactWithText: "INVALID_MUTATION",
        resolve: "done",
        reopen: "done",
        deleteMine: "done",
        restoreMine: "done",
        deleteTheirs: name === "owner" ? "done" : "FORBIDDEN",
        follow: "done",
        createTask: name === "guest" ? "GUEST_READ_ONLY" : "done",
      });
    }
  });
});

interface StoredDatabase {
  readonly name: string;
  readonly version: number;
  readonly stores: readonly {
    readonly name: string;
    readonly keyPath: string;
    readonly indexes: readonly { name: string; keyPath: string; multiEntry: boolean }[];
    readonly records: readonly unknown[];
  }[];
}

/** Puts the replica of the released v2 client on the device, in place of any other. */
async function installOldReplica(page: Page, fixture: ProjectAcceptance) {
  const url = new URL("./fixtures/workspace-replica-v2.json", import.meta.url);
  const text = readFileSync(url, "utf8")
    .replaceAll("{service}", encodeURIComponent(fixture.service.origin.origin))
    .replaceAll("{workspace}", fixture.workspace.id)
    .replaceAll("{account}", fixture.owner.accountId);
  const { database } = JSON.parse(text) as { database: StoredDatabase };
  await page.evaluate(async (old) => {
    const done = (request: IDBRequest) =>
      new Promise<void>((resolve, reject) => {
        request.addEventListener("success", () => resolve());
        request.addEventListener("error", () => reject(request.error ?? new Error("IndexedDB")));
      });
    for (const { name } of await indexedDB.databases())
      if (name?.startsWith("sigo-workspace-sync:")) await done(indexedDB.deleteDatabase(name));
    const open = indexedDB.open(old.name, old.version);
    open.addEventListener("upgradeneeded", () => {
      for (const { name, keyPath, indexes, records } of old.stores) {
        const store = open.result.createObjectStore(name, { keyPath });
        for (const index of indexes)
          store.createIndex(index.name, index.keyPath, { multiEntry: index.multiEntry });
        for (const record of records) store.add(record);
      }
    });
    await done(open);
    open.result.close();
  }, database);
}

test("a person who updates from v2 finds every comment, and what was never sent", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  await withTask(browser, async (fixture) => {
    const [leen, mei] = [sender(fixture, fixture.owner), sender(fixture, fixture.member)];
    await leen(POST_TASK_COMMENT_MUTATION, { id: "a", taskId: "pay-click", body: "Safari only." });
    await mei(POST_TASK_COMMENT_MUTATION, { id: "b", taskId: "pay-click", body: "Confirmed." });

    const page = await fixture.openOwner();
    await expect(page.getByRole("tab", { name: "Tasks", exact: true })).toBeVisible();
    const url = page.url();
    // A page of the same site without the app, so that nothing holds the replica.
    await page.goto(new URL("/about.html", url).href);
    await installOldReplica(page, fixture);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(url);
    await page.getByRole("tab", { name: "Tasks", exact: true }).click();

    // The list is the Service's. The Task that v2 never sent is not in it, and is not lost.
    await expect(page.getByRole("link", { name: TITLE })).toBeVisible();
    await expect(page.getByRole("link", { name: "Written on the train" })).toHaveCount(0);
    const notice = page.locator('[data-slot="task-toast"]');
    await expect(notice).toContainText("A change was not synced");
    await notice.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(notice.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
      '"title": "Written on the train"',
    );

    await openTask(page);
    await expect(texts(page)).toHaveText(["Safari only.", "Confirmed."]);
    // It is offered until the person closes it, also after another start.
    await page.reload();
    await expect(notice).toContainText("A change was not synced");
  });
});

test("nothing leads to what later stages bring", async ({ browser }) => {
  test.setTimeout(180_000);
  await withTask(browser, async (fixture) => {
    const page = await fixture.openOwner();
    await openTask(page);
    await comment(page, "Safari only.");

    // The page, a comment under the pointer, and its menu.
    await comments(page).first().hover();
    await expect(comments(page).first().getByRole("button")).toHaveCount(2);
    await openMenu(page, "Safari only.");
    await expect(page.getByRole("menuitem")).toHaveText(OWN);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: /subscribe/i })).toHaveCount(0);

    // `/` offers nobody.
    await field(page).click();
    await expect(
      activity(page).getByRole("button", {
        name: /^(?!Attach a file|Comment|Following|Leave a|More|React)/,
      }),
    ).toHaveCount(0);
    await page.keyboard.type("/");
    const slash = page.locator(".sigo-doc-slash-menu");
    await expect(slash).toBeVisible();
    await expect(slash).not.toContainText(/mention|emoji|@/i);
    await page.keyboard.press("Escape");

    // Their `Updates` have no place in the list yet either.
    await page.goBack();
    await expect(page.getByRole("link", { name: TITLE })).toBeVisible();
    await expect(page.getByText("Updates", { exact: true })).toHaveCount(0);
  });
});
