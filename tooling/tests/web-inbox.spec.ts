import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Browser, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import { signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { seedFailedTask } from "./bot-store-seed.ts";
import { cleanUp, layoutRpc, startCore } from "./core-fixture.ts";
import { runDevicesAsync, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { localOwnerFetch } from "./local-environment.ts";
import { BOT_API_PATHS } from "./proto-backend/test-paths.ts";
import { sidebarOf } from "./web-shell-page.ts";

// The account Inbox in the browser workbench (SIGO-1281): three computers with real isolated cores behind the local
// Relay. The third one asks before a new browser connects.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

const agentScript = fileURLToPath(new URL("./web-inbox-agent.py", import.meta.url));

let root: string;
let agents: string;
/** Comes first on the PATH of the Host daemons. */
let programs: string;
let site: AccountSite;
let owner: TestAccount;
let cores: Awaited<ReturnType<typeof startCore>>[] = [];
let studio: LinkedEnvironment;
let attic: LinkedEnvironment;
let guarded: LinkedEnvironment;
/** Terminal address by agent name. */
const addresses = new Map<string, string>();

/** Starts a core whose Space shows these agents, one tab each. */
async function startAgents(browser: Browser, name: string, names: string[], asksFirst = false) {
  const core = await startCore(join(root, `${name}-core`), `${name}-shell`);
  cores.push(core);
  const { runChild } = core;
  if (!runChild) throw new Error("The real core starts terminals.");
  for (const agent of names)
    addresses.set(agent, runChild(null, agent, ["python3", "-u", agentScript, agents, agent]));
  const { version } = (await layoutRpc(core.socketPath, "doc.get")).result as { version: number };
  const tabs = names.map((agent) => ({
    id: `${agent}-tab`,
    name: agent,
    root: {
      id: `${agent}-pane`,
      type: "block",
      content: { terminal: addresses.get(agent) },
    },
  }));
  await layoutRpc(core.socketPath, "doc.set", {
    version,
    value: { spaces: [{ id: name, name, tabs }] },
  });
  return startLinkedEnvironment({
    browser,
    root: join(root, name),
    coreSocket: core.socketPath,
    account: { site, owner },
    env: { PATH: `${programs}:${process.env.PATH}`, SIGO_AGY_HOME: join(root, "agy-home") },
    ...(asksFirst && { newDevices: "default" as const }),
  });
}

async function startInbox({ browser }: { browser: Browser }) {
  test.setTimeout(120_000);
  root = mkdtempSync("/tmp/hb-web-inbox-");
  agents = join(root, "agents");
  mkdirSync(agents);
  programs = join(root, "bin");
  mkdirSync(programs);
  // Chat reads an agent of Antigravity only when the installed program is a version that it knows.
  writeFileSync(join(programs, "agy"), '#!/bin/sh\n[ "$1" = --version ] && echo 1.6.0\n', {
    mode: 0o755,
  });
  site = await startAccountSite({ persistRoot: join(root, "service") });
  owner = await createTestAccount(await site.service.d1(), { name: "ada" });
  studio = await startAgents(browser, "studio", ["alpha", "beta", "gamma"]);
  attic = await startAgents(browser, "attic", ["delta"]);
  guarded = await startAgents(browser, "guarded", ["epsilon"], true);
}

async function stopInbox() {
  await cleanUp(
    () => guarded?.dispose(),
    () => attic?.dispose(),
    () => studio?.dispose(),
    () => site?.dispose(),
    ...cores.map((core) => () => core.stop()),
  );
  cores = [];
  addresses.clear();
  rmSync(root, { recursive: true, force: true });
}

const tell = (agent: string, command: string) =>
  appendFileSync(join(agents, `${agent}.in`), `${command}\n`);

const inboxOf = (page: Page) => sidebarOf(page).locator('[data-slot="sidebar-inbox"]');
const group = (page: Page, label: string) =>
  inboxOf(page).getByRole("region", { name: label, exact: true });
const row = (page: Page, agent: string) =>
  inboxOf(page).locator('[data-slot="inbox-row"]').filter({ hasText: agent });

function access(computer: LinkedEnvironment) {
  const listed = runSigoCapture(computer.env, ["device", "list", "--json"]);
  expect(listed.code, listed.output).toBe(0);
  return z
    .object({
      devices: z.array(z.object({ id: z.string() })),
      pending: z.array(z.object({ deviceId: z.string(), code: z.string() })),
    })
    .parse(JSON.parse(listed.stdout));
}

async function openComputer(page: Page, computer: LinkedEnvironment) {
  await sidebarOf(page)
    .locator(
      `[data-slot="computer-branch"][data-environment-id="${computer.target.environmentId}"]`,
    )
    .getByRole("link")
    .first()
    .click();
}

/** A signed-in browser on the first page that two computers trust, because the person opened both. */
async function openBrowser(browser: Browser) {
  const page = await (await browser.newContext()).newPage();
  await signInAs(page, site.service, owner.sessionToken);
  await page.goto(site.entry);
  for (const computer of [studio, attic]) {
    await openComputer(page, computer);
    await expect(page.locator('[data-slot="computer-surface"][data-connected="true"]')).toBeVisible(
      { timeout: 20_000 },
    );
  }
  await page.goto(site.entry);
  await expect(row(page, "alpha")).toBeVisible({ timeout: 20_000 });
  await expect(row(page, "delta")).toBeVisible({ timeout: 20_000 });
  return page;
}

test.describe("Agent actions", () => {
  test.beforeAll(startInbox);
  test.afterAll(stopInbox);

  test("renaming an agent on another computer changes the tab once", async ({ browser }) => {
    const page = await openBrowser(browser);
    try {
      const read = async () =>
        z
          .object({ version: z.number() })
          .parse((await layoutRpc(cores[0]!.socketPath, "doc.get")).result);
      const before = await read();
      await row(page, "alpha").click({ button: "right" });
      await page.getByRole("menuitem", { name: "Rename" }).click();
      const field = page.getByRole("textbox", { name: "Rename" });
      await field.fill("Build");
      await field.press("Enter");
      await row(page, "alpha").click();
      await expect(page.getByRole("tab", { name: "Build" })).toBeVisible({ timeout: 20_000 });
      expect((await read()).version).toBe(before.version + 1);
      await page.getByRole("tab", { name: "Build" }).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Rename" }).click();
      await field.fill("alpha");
      await field.press("Enter");
      await expect(page.getByRole("tab", { name: "alpha" })).toBeVisible();
    } finally {
      await page.context().close();
    }
  });

  test("filtering the sidebar hides an agent but keeps its notice after a reload", async ({
    browser,
  }) => {
    const page = await openBrowser(browser);
    const sidebar = sidebarOf(page);
    const filter = sidebar.getByRole("button", { name: /^Filter by computer/ });
    await expect(filter).toHaveAccessibleName("Filter by computer: All computers");
    await expect(sidebar).not.toContainText("Inbox");
    const sort = sidebar.getByRole("button", { name: "Group by: State" });
    await sort.click();
    await page.getByRole("menuitemradio", { name: "Space", exact: true }).click();
    await expect(group(page, "studio")).toContainText("alpha");
    await expect(group(page, "attic")).toContainText("delta");
    await sidebar.getByRole("button", { name: "Group by: Space" }).click();
    await page.getByRole("menuitemradio", { name: "State", exact: true }).click();
    const name = await sidebar
      .locator('[data-environment-id="' + studio.target.environmentId + '"]')
      .getAttribute("aria-label");
    await filter.click();
    await page.getByRole("menuitemradio", { name: name! }).click();
    await expect(row(page, "delta")).toHaveCount(0);
    tell("delta", "ask");
    await expect(filter.getByRole("img", { name: "1 needs you on other computers" })).toBeVisible();
    await page.reload();
    await expect(filter).toHaveAccessibleName("Filter by computer: " + name);
    await expect(row(page, "delta")).toHaveCount(0);
    await expect(filter.getByRole("img", { name: "1 needs you on other computers" })).toBeVisible({
      timeout: 20_000,
    });
    await filter.click();
    await page.getByRole("menuitemradio", { name: "All computers" }).click();
    await expect(group(page, "Needs you")).toContainText("delta");
    tell("delta", "working");
    await page.context().close();
  });

  test("a browser away for eight days follows the computers that still trust its keys", async ({
    browser,
  }) => {
    const page = await openBrowser(browser);
    // Age the display copies without moving the browser past the Service's fresh credential expiry.
    await page.goto(new URL("/about.html", site.entry).href);
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open("sigo.offline-snapshots.v1");
          request.addEventListener("error", () => reject(request.error));
          request.addEventListener("success", () => {
            const db = request.result;
            const tx = db.transaction("snapshot", "readwrite");
            const cursor = tx.objectStore("snapshot").openCursor();
            cursor.addEventListener("success", () => {
              const row = cursor.result;
              if (!row) return;
              const { encoded, ...snapshot } = row.value;
              const savedAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
              row.update({
                ...snapshot,
                savedAt,
                encoded: JSON.stringify({ ...JSON.parse(encoded), savedAt }),
              });
              row.continue();
            });
            tx.addEventListener("complete", () => resolve());
            tx.addEventListener("abort", () => reject(tx.error));
            db.close();
          });
        }),
    );
    await page.goto(site.entry);
    await expect(group(page, "Working").locator('[data-slot="inbox-row"]')).toHaveCount(4, {
      timeout: 20_000,
    });
    await expect(row(page, "alpha")).toBeVisible();
    await expect(row(page, "delta")).toBeVisible();
    await page.context().close();
  });

  test("the sidebar shows an agent asking on another computer and opens its terminal", async ({
    browser,
  }) => {
    const page = await openBrowser(browser);
    await expect(group(page, "Working").locator('[data-slot="inbox-row"]')).toHaveCount(4);
    await expect(group(page, "Needs you")).toHaveCount(0);

    tell("alpha", "done");
    await expect(group(page, "Done").locator('[data-slot="inbox-row"]')).toContainText("alpha");
    tell("delta", "ask");
    const waiting = group(page, "Needs you");
    await expect(waiting).toContainText("delta", { timeout: 20_000 });
    await expect(waiting).toContainText("1");
    await expect(row(page, "delta")).toHaveAttribute("title", /Run this command/);
    await row(page, "delta").click();
    await expect(page).toHaveURL(/layoutTab=delta-tab/);
    await expect(row(page, "delta")).toHaveAttribute("aria-current", "page");
    expect(access(guarded).pending).toEqual([]);
    tell("delta", "working");
    await expect(group(page, "Working")).toContainText("delta");
    await page.context().close();
  });

  test("the range of selected agents acts as one across computers", async ({ browser }) => {
    const page = await openBrowser(browser);
    const agents = inboxOf(page).locator('[data-slot="inbox-row"]');
    await expect(agents).toHaveCount(4);
    const before = page.url();
    await agents.first().click({ modifiers: ["Meta"] });
    await agents.last().click({ modifiers: ["Shift"] });
    const bar = page.getByRole("toolbar", { name: "Selected agents" });
    await expect(bar).toContainText("4 selected");
    await expect(page).toHaveURL(before);
    await agents.nth(1).click({ modifiers: ["Meta"] });
    await expect(bar).toContainText("3 selected");
    await agents.first().click({ button: "right" });
    await expect(page.getByRole("menuitem")).toHaveText([
      "Pin",
      "Mark as read",
      "Remind in 1 hour",
      "Delete 3…",
    ]);
    await page.getByRole("menuitem", { name: "Delete 3…" }).click();
    await expect(page.getByRole("alertdialog")).toContainText("Delete 3 agents?");
    await page.getByRole("button", { name: "Cancel" }).click();
    await agents.first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Pin" }).click();
    await expect(group(page, "Pinned")).toContainText("3");
    await bar.getByRole("button", { name: "Clear selection" }).click();
    await expect(bar).toHaveCount(0);
    const pinned = group(page, "Pinned").locator('[data-slot="inbox-row"]');
    await expect(pinned).toHaveCount(3);
    for (let remaining = 3; remaining > 0; remaining--) {
      await pinned.first().click({ button: "right" });
      await page.getByRole("menuitem", { name: "Unpin" }).click();
      await expect(pinned).toHaveCount(remaining - 1);
    }
    await expect(group(page, "Pinned")).toHaveCount(0);
    await page.context().close();
  });

  test("marks made in one browser show in another, and a row opens its terminal", async ({
    browser,
  }) => {
    const first = await openBrowser(browser);
    const second = await openBrowser(browser);
    await openComputer(first, studio);
    await openComputer(second, studio);
    const menu = async (page: Page, agent: string, item: string) => {
      await row(page, agent).hover();
      await page.getByRole("button", { name: `More actions for ${agent}` }).click();
      await page.getByRole("menuitem", { name: item }).click();
    };
    await menu(first, "beta", "Pin");
    await expect(group(second, "Pinned")).toContainText("beta");
    await menu(second, "beta", "Unpin");
    await expect(group(first, "Pinned")).toHaveCount(0);
    await menu(first, "beta", "Mute");
    await expect(row(second, "beta").getByText("Muted")).toBeAttached();

    tell("gamma", "ask");
    await expect(group(second, "Needs you")).toContainText("gamma", { timeout: 20_000 });
    const title = row(second, "gamma").locator('[data-slot="inbox-title"]');
    await expect(title).toHaveAttribute("data-unread", "true");
    await row(first, "gamma").click();
    await expect(title).not.toHaveAttribute("data-unread", "true");
    await menu(first, "gamma", "Remind in 1 hour");
    await expect(group(second, "Snoozed")).toBeVisible();
    await expect(group(second, "Needs you")).toHaveCount(0);
    await expect(row(second, "gamma")).toBeVisible();
    await menu(second, "gamma", "Cancel reminder");
    await expect(group(first, "Needs you")).toContainText("gamma");

    await expect(first).toHaveURL(/layoutTab=gamma-tab/);
    await expect(row(first, "gamma")).toHaveAttribute("aria-current", "page");
    // Another row of the same Space changes the tab: the page, and what it is connected to, stay.
    const spacePage = first.locator('[data-slot="space-page"]');
    await spacePage.evaluate((element) => Reflect.set(element, "__sameSpace", true));
    await row(first, "beta").click();
    await expect(first).toHaveURL(/layoutTab=beta-tab/);
    await expect(row(first, "beta")).toHaveAttribute("aria-current", "page");
    await expect(row(first, "gamma")).not.toHaveAttribute("aria-current", "page");
    const mark = first.locator('[data-tab-id="gamma-tab"] [data-slot="status-dot"]');
    await expect(mark).toHaveAttribute("data-tone", "attention");
    expect(await spacePage.evaluate((element) => Reflect.get(element, "__sameSpace"))).toBe(true);
    tell("gamma", "working");
    await expect(mark).toHaveAttribute("data-tone", "active", { timeout: 20_000 });
    await first.context().close();
    await second.context().close();
  });
});

// Fresh computers keep the device tests independent of grants and marks from the agent tests.
test.describe("Computer access", () => {
  test.beforeAll(startInbox);
  test.afterAll(stopInbox);

  test("a new browser is approved for a background computer after comparing its code", async ({
    browser,
  }) => {
    const page = await openBrowser(browser);
    await openComputer(page, guarded);
    await expect.poll(() => access(guarded).pending, { timeout: 20_000 }).toHaveLength(1);
    const [mine] = access(guarded).pending;
    expect((await runDevicesAsync(guarded.env, "approve", mine!.deviceId.slice(0, 12))).code).toBe(
      0,
    );
    await expect(row(page, "epsilon")).toBeVisible({ timeout: 30_000 });
    await openComputer(page, studio);

    const newcomer = await (await browser.newContext()).newPage();
    await signInAs(newcomer, site.service, owner.sessionToken);
    await newcomer.goto(guarded.remoteHref);
    const code = newcomer.getByLabel("Verification code");
    await expect(code).toBeVisible({ timeout: 20_000 });
    const shown = (await code.textContent())?.trim() ?? "";

    const request = page.getByRole("dialog", { name: /wants to connect to / });
    await expect(request).toContainText(shown, { timeout: 20_000 });
    await expect(page.locator('[data-slot="settings-needs-you"]')).toBeVisible();
    await expect(inboxOf(page).locator('[data-slot="inbox-request"]')).toHaveCount(0);
    await request.getByRole("button", { name: "Approve" }).click();
    await expect(
      newcomer.locator('[data-slot="computer-surface"][data-connected="true"]'),
    ).toBeVisible({ timeout: 30_000 });
    const decided = page.getByRole("dialog", { name: /is connected to / });
    await decided.getByRole("button", { name: "Done" }).click();
    await expect(request).toHaveCount(0);
    await expect(sidebarOf(page).locator('[data-slot="settings-needs-you"]')).toHaveCount(0);
    await newcomer.context().close();
    await page.context().close();
  });

  test("a browser with a key and a copy, but no trust any more, shows no agents and asks for nothing", async ({
    browser,
  }) => {
    const before = new Set(access(attic).devices.map(({ id }) => id));
    const page = await openBrowser(browser);
    const mine = access(attic).devices.find(({ id }) => !before.has(id));
    await page.goto("about:blank");
    expect((await runDevicesAsync(attic.env, "revoke", mine!.id.slice(0, 12))).code).toBe(0);

    await page.goto(site.entry);
    await expect(row(page, "alpha")).toBeVisible({ timeout: 20_000 });
    await expect(sidebarOf(page).getByRole("group", { name: "attic" })).toContainText("No access", {
      timeout: 20_000,
    });
    await expect(inboxOf(page).getByText("delta")).toHaveCount(0);
    expect(access(attic).pending).toEqual([]);
    await page.context().close();
    // The revocation turned New-device approval on (SIGO-1265). The next test opens a new browser without it.
    expect((await runDevicesAsync(attic.env, "approval", "off")).code).toBe(0);
  });

  test("a computer that goes offline keeps its last agents and says why they do not open", async ({
    browser,
  }) => {
    const page = await openBrowser(browser);
    await attic.hostDaemon.stop();
    const away = inboxOf(page).locator('[data-slot="inbox-away"]').filter({ hasText: "delta" });
    await expect(away.locator('[data-slot="inbox-away-row"]')).toContainText("delta", {
      timeout: 30_000,
    });
    await expect(away).toContainText("Offline", { timeout: 60_000 });
    await expect(away).toContainText("when it is online again");
    await expect(away.getByRole("link")).toHaveCount(0);
    await expect(row(page, "alpha")).toBeVisible();

    await page.goto(site.entry);
    await expect(away.locator('[data-slot="inbox-away-row"]')).toContainText("delta", {
      timeout: 20_000,
    });
    await expect(away).toContainText("Offline");

    await attic.restartHostDaemon();
    await expect(row(page, "delta")).toBeVisible({ timeout: 60_000 });
    await page.context().close();
  });

  // This task stays pending on the shared computer. Run after the agent-only counts.
  test("a waiting Local Task on another connected computer appears under Needs you", async ({
    browser,
  }) => {
    const state = join(root, "attic", "state");
    const post = await localOwnerFetch(state, await attic.hostDaemon.origin);
    const created = await post(BOT_API_PATHS.create, {
      name: "Iris",
      preset: "blank",
      avatar: { seed: 1, tone: 1 },
    });
    const { bot } = z.object({ bot: z.object({ id: z.string() }) }).parse(await created.json());
    seedFailedTask(state, { botId: bot.id, title: "Check the build", said: "The build failed." });
    const page = await openBrowser(browser);
    try {
      await openComputer(page, studio);
      await expect(page).toHaveURL(new RegExp(studio.target.environmentId));
      await page.reload();
      await expect(page).toHaveURL(new RegExp(studio.target.environmentId));
      await expect(
        group(page, "Needs you").getByRole("button", { name: /Check the build/ }),
      ).toBeVisible({ timeout: 20_000 });
      expect(access(guarded).pending).toHaveLength(0);
    } finally {
      await page.context().close();
    }
  });
});
