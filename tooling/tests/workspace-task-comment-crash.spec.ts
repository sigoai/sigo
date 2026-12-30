import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { chromium, expect, test, type Page } from "@playwright/test";

import { POST_COMMENT_MUTATION } from "../../contexts/comments/src/contract.ts";
import { CREATE_TASK_MUTATION } from "../../contexts/tasks/src/contract.ts";
import {
  projectMod,
  projectViewport,
  startProjectAcceptance,
  type ProjectAcceptance,
} from "./project-acceptance-fixture.ts";

// Sigo can stop at any moment after `Comment` is pressed. The comment is then there once: posted, and not in its field.

const TASK_ID = "pay-click";
const TITLE = "Fix Safari pay click";
const REPLY = "Leave a reply\u2026";

const activity = (page: Page) => page.getByRole("region", { name: "Activity", exact: true });
const comments = (page: Page) => activity(page).getByRole("article");
const field = (page: Page, name = "Add a comment") =>
  activity(page).getByRole("textbox", { name, exact: true });
const press = (page: Page) => page.keyboard.press(`${projectMod}+Enter`);

async function openTask(page: Page) {
  await page.getByRole("tab", { name: "Tasks", exact: true }).click();
  await page.getByRole("link", { name: TITLE }).click();
  await expect(field(page)).toBeVisible();
}

async function withTask(
  browser: Parameters<typeof startProjectAcceptance>[0],
  run: (fixture: ProjectAcceptance) => Promise<void>,
) {
  const fixture = await startProjectAcceptance(browser);
  try {
    const write = (type: string, payload: Record<string, unknown>) =>
      fixture.client.mutate({ mutationId: crypto.randomUUID(), type, payload });
    await write(CREATE_TASK_MUTATION, { id: TASK_ID, title: TITLE });
    await write(POST_COMMENT_MUTATION, {
      id: "first",
      subject: { kind: "task", id: TASK_ID },
      body: "Safari only.",
    });
    await run(fixture);
  } finally {
    await fixture.dispose();
  }
}

/** From now on no change reaches the outbox on disk, as when Sigo stops before the write is done. */
async function stopOutboxWrites(page: Page) {
  await page.evaluate(() => {
    for (const method of ["add", "put"] as const) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function write(...args) {
        // `idb` waits for whatever it gets.
        if (this.name === "outbox") return new Promise(() => undefined) as never;
        return original.apply(this, args);
      };
    }
  });
}

test("a comment, a reply and an edit survive a stop before they are queued", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  await withTask(browser, async (fixture) => {
    const [mei, leen] = await Promise.all([fixture.openMember(), fixture.openOwner()]);
    await Promise.all([openTask(mei), openTask(leen)]);
    await stopOutboxWrites(leen);

    const own = comments(leen).filter({ hasText: "Safari only." });
    await own.hover();
    await own.getByRole("button", { name: /^More actions/ }).click();
    await leen.getByRole("menuitem", { name: "Edit" }).click();
    await expect(field(leen, "Edit comment")).toBeFocused();
    await leen.keyboard.press(`${projectMod}+a`);
    await leen.keyboard.type("Safari 17 only.");
    await press(leen);
    await activity(leen).getByRole("button", { name: REPLY }).click();
    await expect(field(leen, REPLY)).toBeFocused();
    await leen.keyboard.type("It needs a second tap.");
    await press(leen);
    await field(leen).click();
    await leen.keyboard.type("Fixed on staging.");
    await press(leen);
    // What is typed after it is a draft of its own.
    await leen.keyboard.type("And next");
    const said = ["Safari 17 only.", "It needs a second tap.", "Fixed on staging."];
    for (const text of said) await expect(comments(leen).filter({ hasText: text })).toHaveCount(1);
    await expect(comments(mei)).toHaveCount(1);

    // Two windows start together and both find what was left.
    const other = await leen.context().newPage();
    await Promise.all([leen.reload(), other.goto(leen.url())]);
    for (const page of [leen, other, mei]) {
      await expect(comments(page)).toHaveCount(3);
      for (const text of said)
        await expect(comments(page).filter({ hasText: text })).toHaveCount(1);
    }
    await expect(field(leen)).toHaveText("And next");
    await expect(activity(leen).getByRole("textbox")).toHaveCount(1);

    // Nothing of it is left to be sent again.
    await leen.reload();
    await expect(comments(leen)).toHaveCount(3);
    await expect(field(leen)).toHaveText("And next");
  });
});

/** Ends every process of the browser at once, which leaves on disk only what was written by then. */
function killBrowser(profile: string) {
  const processes = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  const pids = processes
    .split("\n")
    .filter((line) => line.includes(`--user-data-dir=${profile}`))
    .map((line) => Number.parseInt(line, 10));
  expect(pids.length).toBeGreaterThan(0);
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // It went with the process that started it.
    }
  }
}

test("a posted comment does not come back to its field when the browser is killed", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const profile = mkdtempSync(join(tmpdir(), "sigo-comment-crash-"));
  try {
    await withTask(browser, async (fixture) => {
      const start = async () => {
        const context = await chromium.launchPersistentContext(profile, {
          viewport: projectViewport,
          reducedMotion: "reduce",
        });
        return { context, page: await fixture.signInOwner(context) };
      };
      const first = await start();
      await openTask(first.page);
      const url = first.page.url();
      await field(first.page).click();
      await first.page.keyboard.type("Fixed on staging.");
      // Chromium writes `localStorage` to disk some seconds later. The draft is there now, and its end is not.
      await first.page.waitForTimeout(12_000);
      await press(first.page);
      await expect(comments(first.page)).toHaveCount(2);
      const mei = await fixture.openMember();
      await openTask(mei);
      await expect(comments(mei)).toHaveCount(2);
      killBrowser(profile);

      const second = await start();
      await second.page.goto(url);
      await expect(comments(second.page)).toHaveCount(2);
      await expect(field(second.page)).toHaveText("");
      await expect(comments(mei)).toHaveCount(2);
      await second.context.close();
    });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});
