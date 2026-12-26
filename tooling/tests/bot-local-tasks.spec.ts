import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";
import { z } from "zod";

import { seedFailedTask, seedPresentedTask, type SeededChange } from "./bot-store-seed.ts";
import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";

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
  return { repository, base, end, tree, path: "login.ts", added: 1, removed: 1 };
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

test("a result and a failure are answered from Needs you and settle in the conversation", async ({
  browser,
}) => {
  test.setTimeout(180_000);
  await withTwoBrowsers(browser, async ({ env, root, botId, pages: [here, there] }) => {
    const state = join(root, "state");
    seedPresentedTask(state, {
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

    await there.goto(env.botHref(botId), { waitUntil: "domcontentloaded" });
    const inChat = there.getByRole("region", { name: "Review r1: Fix the login page" });
    // Text of an agent is shown as it is.
    await expect(inChat).toContainText("The button works in **Safari** too.", { timeout: 30_000 });
    await expect(inChat).toContainText("1 of 2 not verified");
    const failure = there.getByRole("region", { name: /^Question, failed/ });
    await expect(failure).toContainText("The tests need a database that is not here.");
    await capture(there, "bot-local-tasks-conversation");

    // Away from the conversation both are rows, and a row opens the same card over the page.
    await here.goto(env.href, { waitUntil: "domcontentloaded" });
    const needsYou = here.getByRole("region", { name: "Needs you" });
    await needsYou.getByRole("button", { name: /Fix the login page/ }).click({ timeout: 30_000 });
    const dialog = here.getByRole("dialog", { name: "Iris needs you" });
    const card = dialog.getByRole("region", { name: "Review r1: Fix the login page" });
    await expect(card).toContainText("1 of 2 not verified");
    await expect(card.getByRole("button", { name: "Request changes\u2026" })).toBeEnabled();
    await capture(here, "bot-local-tasks-needs-you");

    await card.getByRole("button", { name: "View all changes" }).click();
    const changes = here.getByRole("dialog", { name: "Changes in r1" });
    await expect(changes).toContainText("export const press = 'pointerdown';");
    await capture(here, "bot-local-tasks-changes");
    await changes.getByRole("button", { name: "Close" }).click();

    await card.getByRole("button", { name: "Accept" }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(needsYou.getByRole("button", { name: /Fix the login page/ })).toBeHidden();
    await expect(inChat).toBeHidden({ timeout: 15_000 });
    await expect(
      there.getByRole("button", { name: /^Accepted r1.*Answered elsewhere/ }),
    ).toBeVisible();

    // The failure is answered in the conversation, and the other browser loses its row.
    await failure.getByRole("button", { name: "Cancel Task\u2026" }).click();
    await capture(there, "bot-local-tasks-cancel");
    await failure.getByRole("button", { name: "Cancel Task", exact: true }).click();
    await expect(failure).toBeHidden({ timeout: 15_000 });
    await expect(needsYou.getByRole("button", { name: /Remove the old payment code/ })).toBeHidden({
      timeout: 15_000,
    });
    await capture(there, "bot-local-tasks-settled");
  });
});
