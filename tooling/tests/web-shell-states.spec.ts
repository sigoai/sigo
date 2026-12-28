import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import { createTestAccount, type TestAccount } from "../../apps/server/test/accounts.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, coreRpc, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { navigationOf, openBots, openPlace, placeIcon, sidebarOf } from "./web-shell-page.ts";
import { space, storedSpaces, writeSpaces } from "./web-spaces.ts";

// What the navigation and its lists show in a narrow window, without anything, and while something cannot be read
// (SIGO-1431, decision 0227): two computers with real isolated cores behind the local Relay. `bare` has no Space.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(120_000);

const agentScript = fileURLToPath(new URL("./web-inbox-agent.py", import.meta.url));
const github = fakeGitHub();
let root: string;
let agents: string;
let site: AccountSite;
let owner: TestAccount;
let cores: Awaited<ReturnType<typeof startCore>>[] = [];
let home: LinkedEnvironment;
let bare: LinkedEnvironment;

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-states-");
  agents = join(root, "agents");
  mkdirSync(agents);
  site = await startAccountSite({ persistRoot: join(root, "service"), github, email: "recording" });
  owner = await createTestAccount(await site.service.d1(), {
    name: "ada",
    email: DEFAULT_GITHUB_USER.email,
  });
  const start = async (name: string) => {
    const core = await startCore(join(root, `${name}-core`), `${name}-shell`);
    cores.push(core);
    return core;
  };
  const link = (name: string, coreSocket: string) =>
    startLinkedEnvironment({
      browser,
      root: join(root, name),
      coreSocket,
      account: { site, owner },
    });
  const homeCore = await start("home");
  if (!homeCore.runChild) throw new Error("The real core starts terminals.");
  const alpha = homeCore.runChild(null, "alpha", ["python3", "-u", agentScript, agents, "alpha"]);
  await writeSpaces(homeCore.socketPath, [space("work", alpha), space("spare", "t7")]);
  home = await link("home", homeCore.socketPath);
  const bareCore = await start("bare");
  await writeSpaces(bareCore.socketPath, []);
  await coreRpc(bareCore.socketPath, "terminal.kill", { terminal: "t7" });
  bare = await link("bare", bareCore.socketPath);
});

test.afterAll(async () => {
  await cleanUp(
    () => bare?.dispose(),
    () => home?.dispose(),
    () => site?.dispose(),
    ...cores.map((core) => () => core.stop()),
  );
  cores = [];
  rmSync(root, { recursive: true, force: true });
});

const tell = (command: string) => appendFileSync(join(agents, "alpha.in"), `${command}\n`);
const toggle = (page: Page) => page.locator("[data-sidebar-toggle]");
const veil = (page: Page) => page.locator('[data-slot="sidebar-veil"]');
const spaceRow = (page: Page, id: string) =>
  sidebarOf(page).locator(`[data-slot="space-row"][data-space-id="${id}"]`);

async function openComputer(page: Page, computer: LinkedEnvironment) {
  await signInAs(page, site.service, owner.sessionToken);
  await page.goto(computer.remoteHref);
  await expect(page.locator('[data-slot="computer-surface"][data-connected="true"]')).toBeVisible({
    timeout: 20_000,
  });
}

/** Both themes of one state, for `pnpm design:conformance` and for looking at them. */
async function shoot(page: Page, place: string, state: string) {
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await recordDesignShot(page, {
      board: "DeskNavigation",
      state: { platform: "web", place, state },
      theme,
    });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

/** How far from the top each row of a list is. */
const rowTops = (page: Page, list: "Spaces" | "Bots") =>
  sidebarOf(page)
    .getByRole("region", { name: list })
    .getByRole("link")
    .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().top)));

test("a narrow window hides the list and keeps the navigation, its numbers and what the person folded", async ({
  page,
}) => {
  await openComputer(page, home);
  await expect(spaceRow(page, "work")).toBeVisible({ timeout: 20_000 });
  tell("ask");
  const waits = placeIcon(page, "Terminals");
  await expect(waits).toHaveAccessibleName(/^Terminals, 1 /, { timeout: 30_000 });
  const { pathname } = new URL(page.url());

  await page.setViewportSize({ width: 819, height: 780 });
  await expect(sidebarOf(page)).toBeHidden();
  await expect(navigationOf(page)).toBeVisible();
  await expect(waits).toHaveAccessibleName(/^Terminals, 1 /);
  await expect(waits).toContainText("1");
  await shoot(page, "terminals", "narrow");

  // It lies over the page, whose width stays; the veil and Escape only close it.
  const pageLeft = async () => (await page.locator(".window-scene-slot").boundingBox())?.x;
  const left = await pageLeft();
  await toggle(page).click();
  await expect(sidebarOf(page)).toBeVisible();
  expect(await pageLeft()).toBe(left);
  await shoot(page, "terminals", "narrowList");
  await veil(page).click({ position: { x: 700, y: 400 } });
  await expect(sidebarOf(page)).toBeHidden();
  await toggle(page).click();
  await page.keyboard.press("Escape");
  await expect(sidebarOf(page)).toBeHidden();
  expect(new URL(page.url()).pathname).toBe(pathname);

  // Opened over the page and then widened: the next narrow window starts without it.
  await toggle(page).click();
  await page.setViewportSize({ width: 1280, height: 780 });
  await expect(sidebarOf(page)).toBeVisible();
  await expect(veil(page)).toHaveCount(0);
  await page.setViewportSize({ width: 819, height: 780 });
  await expect(sidebarOf(page)).toBeHidden();

  // What the person folded stays folded, also after a reload.
  await page.setViewportSize({ width: 1280, height: 780 });
  await toggle(page).click();
  await expect(sidebarOf(page)).toBeHidden();
  await expect(waits).toContainText("1");
  await shoot(page, "terminals", "folded");
  await page.setViewportSize({ width: 819, height: 780 });
  await page.setViewportSize({ width: 1280, height: 780 });
  await expect(toggle(page)).toHaveAccessibleName("Show sidebar");
  await expect(sidebarOf(page)).toBeHidden();
  await page.reload();
  await expect(toggle(page)).toHaveAccessibleName("Show sidebar", { timeout: 20_000 });
  await expect(sidebarOf(page)).toBeHidden();
  await toggle(page).click();
  await expect(sidebarOf(page)).toBeVisible();
  tell("working");
});

test("without a Space or a Workspace the page says what one is for and makes the first", async ({
  page,
}) => {
  await openComputer(page, bare);
  const empty = page.getByRole("region", { name: "Put your agents to work" });
  await expect(empty).toBeVisible({ timeout: 20_000 });
  await expect(sidebarOf(page).getByText("Whoever works in your Spaces.")).toBeVisible();
  await expect(page.getByRole("button", { name: "New Space" })).toHaveCount(1);
  await shoot(page, "terminals", "empty");

  await openPlace(page, "Workspaces");
  await expect(page.getByRole("region", { name: "One place for your team’s work" })).toBeVisible();
  await expect(sidebarOf(page).getByText("Where a team keeps its work.")).toBeVisible();
  await expect(
    page
      .locator(".window-scene-slot")
      .getByRole("button", { name: "New Workspace", exact: true })
      .last(),
  ).toBeVisible();
  await shoot(page, "workspaces", "empty");

  await openPlace(page, "Terminals");
  await empty.getByRole("button", { name: "New Space" }).click();
  await expect(page).toHaveURL(/[?&]space=/, { timeout: 20_000 });
  await expect(page.getByRole("tab")).toBeVisible({ timeout: 20_000 });
  expect(await storedSpaces(cores[1]!.socketPath)).toHaveLength(1);
});

test("a link to Workspaces leads through sign-in and back to Workspaces", async ({ page }) => {
  await routeGitHub(page, github);
  const link = new URL(site.entry);
  link.searchParams.set("workspaces", "open");
  await page.goto(link.href);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(navigationOf(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(placeIcon(page, "Workspaces")).toHaveAttribute("aria-current", "page", {
    timeout: 20_000,
  });
  await expect(sidebarOf(page).getByRole("region", { name: "Workspaces" })).toBeVisible();
});

test("lists that could not be read come back by themselves", async ({ page }) => {
  await signInAs(page, site.service, owner.sessionToken);
  const service = site.service.origin.origin;
  const down = [`${service}/v1/workspaces`, `${service}/v1/account/environments`];
  let refused = 0;
  for (const url of down)
    await page.route(url, (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      refused += 1;
      return route.fulfill({ status: 503, body: "" });
    });
  const link = new URL(site.entry);
  link.searchParams.set("workspaces", "open");
  await page.goto(link.href);
  const sidebar = sidebarOf(page);
  const failed = sidebar.getByText("Could not load your Workspaces");
  const pageFailed = page.getByRole("region", { name: "Could not load Workspaces" });
  await expect(failed).toBeVisible({ timeout: 20_000 });
  await expect(pageFailed).toBeVisible();
  // It says so all the time, also while it asks again.
  const gone = page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let missing = 0;
        const observer = new MutationObserver(() => {
          if (!document.body.textContent.includes("Could not load your Workspaces")) missing += 1;
        });
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        setTimeout(() => resolve(missing), 15_000);
      }),
  );
  const before = refused;
  expect(await gone).toBe(0);
  expect(refused).toBeGreaterThan(before);
  await page.evaluate(() => Reflect.set(window, "__samePage", true));

  for (const url of down) await page.unroute(url);
  await expect(failed).toHaveCount(0, { timeout: 20_000 });
  await expect(pageFailed).toHaveCount(0);
  await openPlace(page, "Terminals");
  await expect(sidebar.locator(`[data-environment-id="${home.target.environmentId}"]`)).toBeVisible(
    { timeout: 20_000 },
  );
  expect(await page.evaluate(() => Reflect.get(window, "__samePage"))).toBe(true);
});

test("the rows stay where they are while their computer is away, and answer again without a reload", async ({
  page,
}) => {
  await openComputer(page, home);
  await expect(spaceRow(page, "work")).toBeVisible({ timeout: 20_000 });
  await openBots(page);
  const nova = sidebarOf(page).locator('[data-slot="bots-list"]').getByRole("link");
  await expect(nova.first()).toBeVisible({ timeout: 20_000 });
  const bots = await rowTops(page, "Bots");
  await openPlace(page, "Terminals");
  const spaces = await rowTops(page, "Spaces");
  await page.evaluate(() => Reflect.set(window, "__samePage", true));
  const note = sidebarOf(page)
    .locator(`[data-environment-id="${home.target.environmentId}"]`)
    .locator('[data-slot="computer-note"]');

  await home.hostDaemon.stop();
  await expect(note).toHaveText("Offline", { timeout: 60_000 });
  expect(await rowTops(page, "Spaces")).toEqual(spaces);
  await openPlace(page, "Bots");
  await expect(nova).toHaveCount(bots.length);
  expect(await rowTops(page, "Bots")).toEqual(bots);

  await home.restartHostDaemon();
  await expect(nova).toHaveCount(bots.length);
  await openPlace(page, "Terminals");
  await expect(note).toHaveCount(0, { timeout: 60_000 });
  expect(await rowTops(page, "Spaces")).toEqual(spaces);
  await spaceRow(page, "spare").click();
  await expect(page.getByRole("tab", { name: "Shell" })).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => Reflect.get(window, "__samePage"))).toBe(true);
});
