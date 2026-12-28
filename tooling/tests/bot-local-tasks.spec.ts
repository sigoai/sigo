import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";
import { z } from "zod";

import { openBotHome } from "./bot-home.ts";
import {
  seedFailedTask,
  seedIdleTask,
  seedPresentedTask,
  type SeededChange,
} from "./bot-store-seed.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";
import { next, placeIcon } from "./web-shell-page.ts";

// The way to a result (the owner asks, an agent works and reports, the Bot presents), a request for changes
// and a new try run with real processes in crates/sigo/tests/integration/foreman_daemon.rs. Here two browsers
// show what a real Host daemon asks, and one of them answers.

/** A repository in which one line of `login.ts` changed. */
function repositoryWithChange(root: string): SeededChange {
  const repository = join(root, "repository");
  mkdirSync(repository);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Sigo", "-c", "user.email=test@sigo.invalid", "-C", repository, ...args],
      { encoding: "utf8" },
    ).trim();
  const commit = (line: string) => {
    writeFileSync(join(repository, "login.ts"), `export const label = "Log in";\n${line}\n`);
    git("add", "login.ts");
    git("commit", "-q", "-m", line);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  const base = commit("export const press = 'click';");
  const end = commit("export const press = 'pointerdown';");
  const tree = git("rev-parse", "HEAD^{tree}");
  // Sigo records the folder of the repository itself.
  return {
    repository: join(repository, ".git"),
    base,
    end,
    tree,
    path: "login.ts",
    added: 1,
    removed: 1,
  };
}

async function withTwoBrowsers(
  browser: Browser,
  run: (test: {
    readonly env: BrowserBotEnvironment;
    readonly root: string;
    readonly botId: string;
    readonly pages: readonly [Page, Page];
  }) => Promise<void>,
) {
  const root = mkdtempSync("/tmp/sigo-bot-local-tasks-");
  const contexts = [await browser.newContext(), await browser.newContext()] as const;
  let env: BrowserBotEnvironment | undefined;
  try {
    env = await startBrowserBotEnvironment({
      browser,
      root,
      coreSocket: join(root, "missing-core.sock"),
    });
    const owner = await env.owner();
    const created = await owner(BOT_API_PATHS.create, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
    });
    const { bot } = z.object({ bot: z.object({ id: z.string() }) }).parse(await created.json());
    const pages = [await contexts[0].newPage(), await contexts[1].newPage()] as const;
    await env.signIn(pages[0]);
    await env.signIn(pages[1]);
    await run({ env, root, botId: bot.id, pages });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
    await env?.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}

async function capture(page: Page, name: string) {
  if (process.env.SIGO_BOTS_CAPTURE_DIR)
    await page.screenshot({ path: join(process.env.SIGO_BOTS_CAPTURE_DIR, `${name}.png`) });
}

test("a result and a failure are answered over the page and settle in the conversation", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  await withTwoBrowsers(browser, async ({ env, root, botId, pages: [here, there] }) => {
    const state = join(root, "state");
    const task = seedPresentedTask(state, {
      botId,
      title: "Fix the login page",
      description: "- [ ] The button works in Safari\n- [ ] VoiceOver reads the label",
      summary: "The button works in **Safari** too.",
      change: repositoryWithChange(root),
      checks: [
        { item: "The button works in Safari", shownBy: "login.ts" },
        { item: "VoiceOver reads the label" },
      ],
    });
    seedFailedTask(state, {
      botId,
      title: "Remove the old payment code",
      said: "The tests need a database that is not here.",
    });

    const link = new URL(env.botHref(botId));
    link.searchParams.set("decision", `task:${task.id}:r1`);
    await there.goto(link.href, { waitUntil: "domcontentloaded" });
    const inChat = there.getByRole("region", { name: "Review: Fix the login page" });
    await expect(inChat).toContainText("VoiceOver reads the label", { timeout: 30_000 });
    await expect(inChat).toContainText("1 of 2 checked");
    await expect(inChat).toBeInViewport();
    await expect(there.locator("[data-linked-decision]")).toContainText("Fix the login page");
    const failure = there.getByRole("region", { name: /^Question, failed/ });
    await expect(failure).toContainText("The tests need a database that is not here.");
    await capture(there, "bot-local-tasks-conversation");

    // Away from the conversation both are counted, and Next opens the same card over the page.
    await here.goto(env.href, { waitUntil: "domcontentloaded" });
    const bots = placeIcon(here, "Bots");
    await expect(bots).toHaveAccessibleName("Bots, 2 need you", { timeout: 30_000 });
    await next(here);
    const dialog = here.getByRole("dialog", { name: "Iris needs you" });
    const card = dialog.getByRole("region", { name: "Review: Fix the login page" });
    await expect(card).toContainText("1 of 2 checked");
    // Text of an agent is shown as it is.
    await expect(card).toContainText("The button works in **Safari** too.");
    await expect(card.getByRole("button", { name: "Request changes\u2026" })).toBeEnabled();
    await capture(here, "bot-local-tasks-needs-you");

    await card.getByRole("button", { name: "View all changes" }).click();
    const changes = here.getByRole("dialog", { name: "Changes" });
    await expect(changes).toContainText("export const press = 'pointerdown';");
    await capture(here, "bot-local-tasks-changes");
    await changes.getByRole("button", { name: "Close" }).click();

    await card.getByRole("button", { name: "Details of this Task" }).click();
    const words = here.getByRole("region", { name: "Task: Fix the login page" });
    await expect(words).toContainText("VoiceOver reads the label");
    await words.getByRole("button", { name: "Close" }).click();
    await expect(words).toBeHidden();

    await card.getByRole("button", { name: "Accept" }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(bots).toHaveAccessibleName("Bots, 1 needs you", { timeout: 15_000 });
    await expect(inChat).toBeHidden({ timeout: 15_000 });
    await expect(
      there.getByRole("button", { name: /^Fix the login page.*Accepted on another device/ }),
    ).toBeVisible();

    await expect(there.getByText("This decision has already been handled.")).toBeVisible();
    link.searchParams.set("decision", `task:${task.id}:r2`);
    await there.goto(link.href);
    await expect(there.getByText("This decision could not be found.")).toBeVisible();

    // `Next` opens the question of the Bot over the page, as it did the Review.
    await next(here);
    await expect(dialog.getByRole("region", { name: /^Question, failed/ })).toContainText(
      "The tests need a database that is not here.",
    );
    await dialog.getByRole("button", { name: "Close" }).first().click();
    await expect(dialog).toBeHidden();

    // The failure is answered in the conversation, and the other browser loses its count.
    await failure.getByRole("button", { name: "Cancel Task\u2026" }).click();
    await capture(there, "bot-local-tasks-cancel");
    await failure.getByRole("button", { name: "Cancel Task", exact: true }).click();
    await expect(failure).toBeHidden({ timeout: 15_000 });
    await expect(bots).toHaveAccessibleName("Bots", { timeout: 15_000 });
    await capture(there, "bot-local-tasks-settled");
  });
});

test("a Task is changed and canceled on its page, and one that nobody works on leads to the Bot", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  await withTwoBrowsers(browser, async ({ env, root, botId, pages: [here, there] }) => {
    seedIdleTask(join(root, "state"), {
      botId,
      title: "Remove the old payment code",
      description: "Nobody uses it.\n\n- [ ] Tests pass",
    });
    await here.goto(env.botHref(botId), { waitUntil: "domcontentloaded" });
    await there.goto(env.botHref(botId), { waitUntil: "domcontentloaded" });
    const home = await openBotHome(here, "tasks");
    const homeThere = await openBotHome(there, "tasks");
    await home.getByRole("button", { name: "Remove the old payment code" }).click();
    await expect(home.getByRole("heading", { name: "Remove the old payment code" })).toBeVisible();
    await expect(home.getByRole("region", { name: "Done when" })).toContainText("Tests pass");
    await capture(here, "bot-local-tasks-details");

    await home.getByRole("button", { name: "More for Remove the old payment code" }).click();
    await here.getByRole("menuitem", { name: "Edit\u2026" }).click();
    await home.getByRole("textbox", { name: "Task" }).fill("Remove the old payment pages");
    await capture(here, "bot-local-tasks-edit");
    await home.getByRole("button", { name: "Save" }).click();
    await expect(home.getByRole("heading", { name: "Remove the old payment pages" })).toBeVisible();
    await expect(home.getByRole("region", { name: "Done when" })).toContainText("Tests pass");
    await expect(
      homeThere.getByRole("button", { name: "Remove the old payment pages" }),
    ).toBeVisible({ timeout: 15_000 });

    await home.getByRole("button", { name: "Tell Iris what to do\u2026" }).click();
    const message = here.getByRole("textbox", { name: "Message Iris" });
    await expect(message).toBeFocused();
    await expect(message).toContainText("About \u201cRemove the old payment pages\u201d:");
    await capture(here, "bot-local-tasks-tell");

    await homeThere.getByRole("button", { name: "Remove the old payment pages" }).click();
    await homeThere.getByRole("button", { name: "More for Remove the old payment pages" }).click();
    await there.getByRole("menuitem", { name: "Cancel Task\u2026" }).click();
    const question = there.getByRole("alertdialog", { name: "Cancel this Task?" });
    await question.getByRole("button", { name: "Cancel Task" }).click();
    await expect(question).toBeHidden();
    for (const each of [home, homeThere])
      await expect(each.getByRole("button", { name: "Tell Iris what to do\u2026" })).toBeHidden({
        timeout: 15_000,
      });
  });
});

/** A page on a port of this computer, as an agent leaves one running. */
async function startSite() {
  const server = createServer((request, response) => {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>Pay</title><h1>Pay page at ${request.url}</h1>`);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = z.object({ port: z.number() }).parse(server.address());
  return {
    url: `http://127.0.0.1:${address.port}/pay`,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test("an earlier result stays on the page of its Task, and its preview opens in a tab that only this browser can load", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  const site = await startSite();
  try {
    await withTwoBrowsers(browser, async ({ env, root, botId, pages: [page] }) => {
      seedPresentedTask(join(root, "state"), {
        botId,
        title: "Fix the pay page",
        summary: "The pay button works again.",
        change: repositoryWithChange(root),
        preview: { state: "asleep", title: "Pay page", targetUrl: site.url },
      });
      await page.goto(env.botHref(botId), { waitUntil: "domcontentloaded" });
      const home = await openBotHome(page, "tasks");
      await home.getByRole("button", { name: "Fix the pay page" }).click();
      const result = home.getByRole("region", { name: "Result" });
      await expect(result).toContainText("1 file changed");
      await capture(page, "bot-local-tasks-result");

      const opened = page.context().waitForEvent("page");
      await result.getByRole("button", { name: "Wake and open the preview" }).click();
      const preview = await opened;
      await expect(preview.getByRole("heading")).toHaveText("Pay page at /pay", {
        timeout: 30_000,
      });
      const { origin, pathname } = new URL(preview.url());
      expect(pathname).toContain("/preview/app/");
      expect(origin).not.toBe(new URL(env.href).origin);
      expect((await fetch(preview.url())).status).toBe(401);
      await expect(
        result.getByRole("button", { name: "Open the preview", exact: true }),
      ).toBeVisible({ timeout: 15_000 });
    });
  } finally {
    await site.stop();
  }
});
