import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import {
  createTestAccount,
  createTestSession,
  type TestAccount,
} from "../../apps/server/test/accounts.ts";
import { DEFAULT_GITHUB_USER, fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { routeGitHub, signInAs, startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { runDevicesAsync, runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import {
  myComputers,
  noBotToOpen,
  openHome,
  openPlace,
  placeIcon,
  sidebarOf,
  signOutFromSidebar,
} from "./web-shell-page.ts";
import { space, writeSpaces } from "./web-spaces.ts";

// The browser workbench frame (ADR-0098, SIGO-1276): two computers with real isolated cores behind the
// local Relay. The second one asks before a new browser connects.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

const github = fakeGitHub();
let root: string;
let site: AccountSite;
let owner: TestAccount;
let core: Awaited<ReturnType<typeof startCore>>;
let otherCore: Awaited<ReturnType<typeof startCore>>;
let home: LinkedEnvironment;
let other: LinkedEnvironment;
let second: string;

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-shell-");
  core = await startCore(join(root, "core"), "shell-probe");
  otherCore = await startCore(join(root, "other-core"), "other-probe");
  if (!core.runChild) throw new Error("The real core starts terminals.");
  second = core.runChild(null, "second", ["sleep", "3600"]);
  await writeSpaces(core.socketPath, [space("alpha", "t7"), space("beta", second)]);
  site = await startAccountSite({ persistRoot: join(root, "service"), github, email: "recording" });
  owner = await createTestAccount(await site.service.d1(), {
    name: "ada",
    email: DEFAULT_GITHUB_USER.email,
  });
  const account = { site, owner };
  home = await startLinkedEnvironment({
    browser,
    root: join(root, "home"),
    coreSocket: core.socketPath,
    account,
  });
  other = await startLinkedEnvironment({
    browser,
    root: join(root, "other"),
    coreSocket: otherCore.socketPath,
    account,
    newDevices: "default",
  });
});

test.afterAll(async () => {
  await cleanUp(
    () => other?.dispose(),
    () => home?.dispose(),
    () => site?.dispose(),
    () => otherCore?.stop(),
    () => core?.stop(),
  );
  rmSync(root, { recursive: true, force: true });
});

const branch = (page: Page, computer: LinkedEnvironment) =>
  sidebarOf(page).locator(`[data-environment-id="${computer.target.environmentId}"]`);
const computerRow = (page: Page, computer: LinkedEnvironment) =>
  branch(page, computer).getByRole("link").first();
const spaceRow = (page: Page, name: string) =>
  branch(page, home).locator(`[data-slot="space-row"][data-space-id="${name}"]`);
const tab = (page: Page) => page.getByRole("tab", { name: "Shell" });
const newBot = (page: Page) => sidebarOf(page).getByRole("button", { name: "New Bot" });

/** Opens Terminals as the owner, without a computer to return to. */
async function signIn(page: Page) {
  await signInAs(page, site.service, owner.sessionToken);
  await page.goto(site.entry);
  await expect(sidebarOf(page)).toBeVisible({ timeout: 20_000 });
  await openPlace(page, "Terminals");
}

/** Bots of a computer without a Bot: the page of the one that the first message makes. */
async function expectFirstBot(page: Page) {
  await expect(page).toHaveURL(new RegExp(`${home.target.environmentId}/bots\\?`), {
    timeout: 20_000,
  });
  await expect(page.getByRole("alert")).toHaveCount(0);
}

function pendingDevices() {
  const listed = runSigoCapture(other.env, ["device", "list", "--json"]);
  expect(listed.code, listed.output).toBe(0);
  return z
    .object({ pending: z.array(z.object({ code: z.string(), deviceId: z.string() })) })
    .parse(JSON.parse(listed.stdout)).pending;
}
const pendingRequests = () => pendingDevices().map(({ code }) => code);

function expireRequests() {
  using database = new DatabaseSync(join(other.env.SIGO_STATE_DIR ?? "", "access.sqlite"));
  database.exec("PRAGMA busy_timeout = 5000");
  database.exec("UPDATE pending_approvals SET expires_at = 1");
}

function wasmRequests(page: Page): string[] {
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (/\.wasm|terminal[.-]worker|ghostty/i.test(url)) requests.push(url);
  });
  return requests;
}

test("the lists switch computers, Spaces and terminals without a new page", async ({ page }) => {
  const wasm = wasmRequests(page);
  await signIn(page);
  await expect(myComputers(page)).toBeVisible();
  await page.evaluate(() => Reflect.set(window, "__samePage", true));

  expect(wasm, "My computers does not load the terminal engine").toEqual([]);

  await computerRow(page, home).click();
  await expect(spaceRow(page, "alpha")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("list", { name: "Terminals" }).getByRole("link")).toHaveCount(2);

  await spaceRow(page, "beta").click();
  await expect(spaceRow(page, "beta")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "beta" })).toBeVisible();
  await expect(tab(page)).toBeVisible({ timeout: 20_000 });
  expect(wasm.length).toBeGreaterThan(0);

  // Each place keeps its page: the terminal is still in front after a look at the others.
  await openPlace(page, "Workspaces");
  await expect(page).toHaveURL(/workspaces=/);
  await expect(sidebarOf(page).getByRole("region", { name: "Workspaces" })).toBeVisible();
  await openPlace(page, "Bots");
  await expect(sidebarOf(page).getByRole("region", { name: "Bots" })).toBeVisible();
  await expect(placeIcon(page, "Terminals")).not.toHaveAttribute("aria-current", "page");
  await openPlace(page, "Terminals");
  await expect(page).toHaveURL(/space=beta.*layoutTab=beta-tab/);
  await expect(spaceRow(page, "beta")).toHaveAttribute("aria-current", "page");

  await spaceRow(page, "alpha").click();
  await expect(page).toHaveURL(/space=alpha.*layoutTab=alpha-tab/);
  await expect(page.getByRole("status").filter({ hasText: "Observing" })).toBeVisible({
    timeout: 20_000,
  });
  expect(await page.evaluate(() => Reflect.get(window, "__samePage"))).toBe(true);
});

test("the keyboard reaches each place, and an old link marks its own", async ({ page }) => {
  await signIn(page);
  await placeIcon(page, "Bots").focus();
  await expect(page.getByRole("tooltip", { name: "Bots" })).toBeVisible();
  for (const name of ["Terminals", "Workspaces"] as const) {
    await page.keyboard.press("Tab");
    await expect(placeIcon(page, name)).toBeFocused();
  }
  await page.keyboard.press("Enter");
  await expect(placeIcon(page, "Workspaces")).toHaveAttribute("aria-current", "page");

  const service = `service=${encodeURIComponent(site.service.origin.origin)}`;
  const id = home.target.environmentId;
  const links = [
    [`/computers/${id}/bots/bot_0123456789abcdef`, "Bots"],
    [`/computers/${id}?space=alpha&core=main&`, "Terminals"],
    [`/computers/${id}/terminals/main/t7`, "Terminals"],
    ["/?workspaces=open&", "Workspaces"],
    ["/?explainers=open&", "Workspaces"],
  ] as const;
  for (const [path, name] of links) {
    await page.goto(`${site.webOrigin}${path}${path.includes("?") ? "" : "?"}${service}`);
    await expect(placeIcon(page, name)).toHaveAttribute("aria-current", "page", {
      timeout: 20_000,
    });
    await expect(page.locator('[data-place][aria-current="page"]')).toHaveCount(1);
  }
});

test("a computer that asks first gets a request only when it is opened, and its row says so", async ({
  page,
}) => {
  await signIn(page);
  await computerRow(page, home).click();
  await expect(spaceRow(page, "alpha")).toBeVisible({ timeout: 20_000 });
  await expect(computerRow(page, other)).toBeVisible();
  await expect(branch(page, other).getByRole("button")).toHaveCount(0);
  // A computer that answered can be given a Bot from any page.
  await openPlace(page, "Bots");
  await expect(newBot(page)).toBeVisible();
  expect(pendingRequests()).toEqual([]);

  await openPlace(page, "Terminals");
  await computerRow(page, other).click();
  await expect.poll(pendingRequests, { timeout: 20_000 }).toHaveLength(1);
  const note = branch(page, other).locator('[data-slot="computer-note"]');
  await expect(note).toHaveText("Waiting for approval");
  await computerRow(page, home).click();
  await expect(spaceRow(page, "alpha")).toBeVisible();
  await expect(note).toHaveText("Waiting for approval");

  // Only a computer that answered is a place to return to.
  await page.goto(site.entry);
  await expect(page).toHaveURL(new RegExp(home.target.environmentId));
});

test("a request that expires is asked again only while its computer is in front", async ({
  page,
}) => {
  await signIn(page);
  const before = pendingRequests();
  const asked = () => pendingRequests().filter((code) => !before.includes(code));
  await computerRow(page, other).click();
  await expect.poll(asked, { timeout: 20_000 }).toHaveLength(1);
  const first = asked();

  // A computer that did not answer is not where Terminals leads back to.
  await openHome(page);
  await openPlace(page, "Terminals");
  await expect(myComputers(page)).toBeVisible();
  expireRequests();
  // Longer than the polling interval and the reconnect after it.
  await page.waitForTimeout(12_000);
  expect(asked().filter((code) => !first.includes(code))).toEqual([]);

  // The browser now holds a key for that computer, which is not yet trust.
  await page.reload();
  await expect(myComputers(page)).toBeVisible();
  await expect(branch(page, other)).toBeVisible();
  await page.waitForTimeout(3_000);
  await expect(branch(page, other).getByRole("button")).toHaveCount(0);
  expect(asked().filter((code) => !first.includes(code))).toEqual([]);

  await computerRow(page, other).click();
  await expect
    .poll(() => asked().filter((code) => !first.includes(code)), { timeout: 20_000 })
    .toHaveLength(1);
});

test("a return to a computer that took back its trust asks it for nothing", async ({ page }) => {
  await signIn(page);
  await computerRow(page, home).click();
  await expect(spaceRow(page, "alpha")).toBeVisible({ timeout: 20_000 });
  const before = pendingRequests();
  // The second computer trusts this browser too, and it is the last place.
  await computerRow(page, other).click();
  await expect.poll(() => pendingRequests().length, { timeout: 20_000 }).toBe(before.length + 1);
  const mine = pendingDevices().find(({ code }) => !before.includes(code));
  expect((await runDevicesAsync(other.env, "approve", mine!.deviceId.slice(0, 12))).code).toBe(0);
  await expect(page.locator('[data-slot="computer-surface"][data-connected="true"]')).toBeVisible({
    timeout: 20_000,
  });
  // The copy of what the computer said is written with a delay.
  await page.waitForTimeout(2_000);
  await page.goto("about:blank");
  expect((await runDevicesAsync(other.env, "revoke", mine!.deviceId.slice(0, 12))).code).toBe(0);
  const asked = pendingRequests();

  await page.goto(site.entry);
  await expectFirstBot(page);
  await page.waitForTimeout(3_000);
  expect(pendingRequests()).toEqual(asked);
});

test("a last place that is gone leads to Bots", async ({ page }) => {
  await signIn(page);
  await computerRow(page, home).click();
  await spaceRow(page, "beta").click({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "beta" })).toBeVisible();

  await page.goto("about:blank");
  await writeSpaces(core.socketPath, [space("alpha", "t7")]);
  await page.goto(site.entry);
  await expectFirstBot(page);
  await writeSpaces(core.socketPath, [space("alpha", "t7"), space("beta", second)]);
});

test("a last place on a core that is gone leads to Bots, and its own link says so", async ({
  page,
}) => {
  await signIn(page);
  await computerRow(page, home).click();
  await spaceRow(page, "beta").click({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "beta" })).toBeVisible();
  const gone = new URL(page.url());
  const coreId = gone.searchParams.get("core") ?? "";
  expect(coreId).not.toBe("");

  await page.goto("about:blank");
  await page.goto(new URL("/about.html", site.entry).href);
  await page.evaluate((id) => {
    for (const [key, value] of Object.entries(localStorage))
      if (key.startsWith("sigo:last-location"))
        localStorage.setItem(key, value.replace(id, "gone"));
  }, coreId);
  await page.goto(site.entry);
  await expectFirstBot(page);

  gone.searchParams.set("core", "gone");
  await page.goto(gone.href);
  await expect(page.getByText("This Space is closed.")).toBeVisible({ timeout: 20_000 });
});

test("a Space that closes after the return says so instead of leading to Bots", async ({
  page,
}) => {
  await signIn(page);
  await computerRow(page, home).click();
  await spaceRow(page, "beta").click({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "beta" })).toBeVisible();
  await page.goto(site.entry);
  await expect(page).toHaveURL(/space=beta/);
  await expect(page.getByRole("heading", { name: "beta" })).toBeVisible({ timeout: 20_000 });
  await expect(tab(page), "live, not from the snapshot").toBeVisible({ timeout: 20_000 });

  await writeSpaces(core.socketPath, [space("alpha", "t7")]);
  await expect(page.getByText("This Space is closed.")).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/space=beta/);
  await writeSpaces(core.socketPath, [space("alpha", "t7"), space("beta", second)]);
});

test("a narrow window shows one pane, and the sidebar opens over it", async ({ page }) => {
  await signIn(page);
  await computerRow(page, home).click();
  await expect(spaceRow(page, "alpha")).toBeVisible({ timeout: 20_000 });

  await page.setViewportSize({ width: 390, height: 780 });
  await expect(sidebarOf(page)).toBeHidden();
  await expect(page.getByRole("button", { name: /split/i })).toHaveCount(0);
  const toggle = page.locator("[data-sidebar-toggle]");
  await toggle.click();
  await expect(sidebarOf(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sidebarOf(page)).toBeHidden();
  await expect(toggle).toBeFocused();

  await toggle.click();
  await page.locator('[data-slot="sidebar-veil"]').click({ position: { x: 290, y: 400 } });
  await expect(sidebarOf(page)).toBeHidden();

  await toggle.click();
  await spaceRow(page, "alpha").click();
  await expect(sidebarOf(page)).toBeHidden();
  await expect(page.getByRole("heading", { name: "alpha" })).toBeVisible();
  await expect(page.locator(".window-scene-slot")).toBeFocused();

  // The row of the page already in front is a choice too.
  await toggle.click();
  await spaceRow(page, "alpha").click();
  await expect(sidebarOf(page)).toBeHidden();
  await expect(page.locator(".window-scene-slot")).toBeFocused();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBe(390);

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(sidebarOf(page)).toBeVisible();
});

test("a new page and a new sign-in return to the last place, and signing out forgets it", async ({
  page,
  context,
}) => {
  const sessionKey = `sigo-account:${site.service.origin.origin}`;
  const session = await createTestSession(await site.service.d1(), owner.accountId);
  await routeGitHub(page, github);
  await page.goto(site.entry);
  // Stored once, so that the session can end below; the Service limits real sign-ins in a row.
  await page.evaluate(([key, token]) => localStorage.setItem(key, token), [
    sessionKey,
    session,
  ] as const);
  await page.goto(site.entry);
  await expect(noBotToOpen(page)).toBeVisible({ timeout: 20_000 });
  await openPlace(page, "Terminals");
  await computerRow(page, home).click();
  await page
    .getByRole("list", { name: "Terminals" })
    .getByRole("link", { name: "t7" })
    .click({ timeout: 20_000 });
  await expect(page).toHaveURL(/layoutTab=alpha-tab/);
  await expect(page.getByRole("status").filter({ hasText: "Observing" })).toBeVisible({
    timeout: 20_000,
  });

  const reopened = await context.newPage();
  await reopened.goto(site.entry);
  await expect(reopened).toHaveURL(/layoutTab=alpha-tab/);
  await reopened.close();

  const ended = await site.service.fetch("/api/auth/sign-out", {
    method: "POST",
    headers: { Authorization: `Bearer ${session}` },
  });
  expect(ended.status).toBe(200);
  await page.goto(site.entry);
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(page).toHaveURL(/layoutTab=alpha-tab/, { timeout: 20_000 });

  await signOutFromSidebar(page);
  await expect(page.getByRole("heading", { name: "Sign in to Sigo" })).toBeVisible({
    timeout: 20_000,
  });
  await page.getByRole("button", { name: "Continue with GitHub" }).click();
  await expect(noBotToOpen(page)).toBeVisible({ timeout: 20_000 });
  await openPlace(page, "Terminals");
  await expect(myComputers(page)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe("/computers");
});

test("an offline computer shows what this browser saw last", async ({ page }) => {
  await signIn(page);
  await computerRow(page, home).click();
  await expect(spaceRow(page, "alpha")).toBeVisible({ timeout: 20_000 });
  // The snapshot is written with a delay; without it the reload below would prove nothing.
  await page.waitForTimeout(2_000);

  await home.hostDaemon.stop();
  await expect(branch(page, home).locator('[data-slot="computer-note"]')).toHaveText("Offline", {
    timeout: 60_000,
  });
  await expect(spaceRow(page, "alpha")).toBeVisible();

  await page.reload();
  await expect(branch(page, home).locator('[data-slot="computer-note"]')).toHaveText("Offline", {
    timeout: 20_000,
  });
  await expect(spaceRow(page, "alpha")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "last saw it" })).toBeVisible();
  const list = page.getByRole("list", { name: "Terminals" });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await expect(list.getByRole("link")).toHaveCount(0);
});
