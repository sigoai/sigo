import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { startBrowserBotEnvironment, type BrowserBotEnvironment } from "./browser-bot-fixture.ts";
import { cleanUp } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";
import { openBots, openPlace, sidebarOf } from "./web-shell-page.ts";
import { isolatedCore, space, writeSpaces } from "./workbench-route-fixture.ts";

// A feature that fails is unavailable in its own place, and the rest goes on (SIGO-1161, ADR-0095):
// the browser, a real Host daemon over the relay and a real isolated `herdr-core`.

test("a Bots database that does not fit says Bots unavailable in the browser while the Space stays open", async ({
  browser,
  page,
}) => {
  test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
  test.setTimeout(120_000);
  const root = mkdtempSync("/tmp/sigo-w1161-");
  const socket = join(root, "core.sock");
  const core = isolatedCore(root, socket);
  let env: BrowserBotEnvironment | undefined;
  const migrationName = (from: string, to: string) => {
    using database = new DatabaseSync(join(root, "state", "bots.sqlite"));
    database.exec("PRAGMA busy_timeout = 5000");
    const changed = database
      .prepare("UPDATE schema_migrations SET name = ? WHERE namespace = 'bots' AND name = ?")
      .run(to, from);
    expect(changed.changes).toBe(1);
  };
  const firstMigration = () => {
    using database = new DatabaseSync(join(root, "state", "bots.sqlite"), { readOnly: true });
    const row = database
      .prepare(
        "SELECT name FROM schema_migrations WHERE namespace = 'bots' ORDER BY version LIMIT 1",
      )
      .get();
    return z.object({ name: z.string() }).parse(row).name;
  };
  try {
    const terminals = core.start();
    await writeSpaces(socket, [space("sp-work", "sigo", terminals.shell)]);
    env = await startBrowserBotEnvironment({ browser, root, coreSocket: socket });
    const sidebar = sidebarOf(page);
    const notice = sidebar.getByRole("status").filter({ hasText: "Bots unavailable" });
    const spaceRow = sidebar.locator('[data-slot="space-row"][data-space-id="sp-work"]');

    // The Bot creates the database, which then looks like the one of another build.
    const owner = await env.owner();
    const created = await owner(BOT_API_PATHS.create, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
    });
    expect(created.status).toBe(200);
    await env.signIn(page);
    await page.goto(env.href, { waitUntil: "domcontentloaded" });
    await openBots(page);
    await sidebar.locator('[data-slot="bot-row"]').click({ timeout: 20_000 });
    const conversation = page.getByRole("main", { name: "Iris session" });
    await expect(conversation).toBeVisible({ timeout: 20_000 });
    await expect(notice).toHaveCount(0);
    let migration = "";
    // The group can stand before the Host daemon has migrated the database.
    await expect(() => {
      migration = firstMigration();
    }).toPass({ timeout: 20_000 });
    migrationName(migration, "from_another_build");
    await env.linked.restartHostDaemon();

    await expect(notice).toBeVisible({ timeout: 40_000 });
    await expect(notice).toContainText(/Run sigo doctor on .+ to fix it\./);
    await expect(page.locator("body")).not.toContainText(/degraded/i);
    await recordDesignShot(page, {
      board: "DeskShell",
      state: { platform: "web", bots: "needsFix" },
    });
    // A page that opens now says the same, with the step to take.
    await page.reload();
    const failed = page.getByRole("region", { name: "Bots unavailable" });
    await expect(failed).toBeVisible({ timeout: 40_000 });
    await expect(failed).toContainText(/Run sigo doctor on .+ to fix it\./);
    await expect(failed.getByRole("button", { name: "Try again" })).toBeEnabled();
    // The rest of the same computer goes on.
    await openPlace(page, "Terminals");
    await spaceRow.click();
    await expect(spaceRow).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("tab")).toBeVisible({ timeout: 20_000 });

    await openPlace(page, "Bots");
    await expect(failed).toBeVisible({ timeout: 20_000 });
    migrationName("from_another_build", migration);
    await env.linked.restartHostDaemon();
    await expect(notice).toHaveCount(0, { timeout: 40_000 });
    await expect(sidebar.locator('[data-slot="bot-row"]')).toBeVisible();
    await expect(conversation).toBeVisible({ timeout: 40_000 });
    await expect(failed).toHaveCount(0);
  } finally {
    await cleanUp(
      () => env?.dispose(),
      () => core.stop(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
