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
import { runSigoCapture } from "./host-daemon-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { sidebarOf, signOutFromSidebar } from "./web-shell-page.ts";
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
    github: DEFAULT_GITHUB_USER,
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
  sidebarOf(page).locator(
    `[data-slot="computer-branch"][data-environment-id="${computer.target.environmentId}"]`,
  );
const computerRow = (page: Page, computer: LinkedEnvironment) =>
  branch(page, computer).getByRole("link").first();
const spaceRow = (page: Page, name: string) =>
  branch(page, home).locator(`[data-slot="space-row"][data-space-id="${name}"]`);
const tab = (page: Page) => page.getByRole("tab", { name: "Shell" });
const homeHeading = (page: Page) => page.getByRole("heading", { name: "My computers" });

/** Opens the first-use page as the owner. */
async function signIn(page: Page) {
  await signInAs(page, site.service, owner.sessionToken);
  await page.goto(site.entry);
  await expect(sidebarOf(page)).toBeVisible({ timeout: 20_000 });
}

function pendingRequests(): string[] {
  const listed = runSigoCapture(other.env, ["device", "list", "--json"]);
  expect(listed.code, listed.output).toBe(0);
  return z
    .object({ pending: z.array(z.object({ code: z.string() })) })
    .parse(JSON.parse(listed.stdout))
    .pending.map(({ code }) => code);
}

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

test("the sidebar switches computers, Spaces and terminals without a new page", async ({
  page,
}) => {
  const wasm = wasmRequests(page);
  await signIn(page);
  await expect(homeHeading(page)).toBeVisible();
  await expect(sidebarOf(page).getByText("Agents", { exact: true })).toBeVisible();
  await page.evaluate(() => Reflect.set(window, "__samePage", true));

  expect(wasm, "the first-use page does not load the terminal engine").toEqual([]);

  await computerRow(page, home).click();
  await expect(spaceRow(page, "alpha")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("list", { name: "Terminals" }).getByRole("link")).toHaveCount(2);

  await spaceRow(page, "beta").click();
  await expect(spaceRow(page, "beta")).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: "beta" })).toBeVisible();
  await expect(tab(page)).toBeVisible({ timeout: 20_000 });
  expect(wasm.length).toBeGreaterThan(0);

  await sidebarOf(page).getByRole("link", { name: "Tasks", exact: true }).click();
  await expect(page).toHaveURL(/workspaces=/);
  await expect(spaceRow(page, "beta")).not.toHaveAttribute("aria-current", "page");

  await spaceRow(page, "alpha").click();
  await expect(page).toHaveURL(/space=alpha.*layoutTab=alpha-tab/);
  await expect(page.getByRole("status").filter({ hasText: "Observing" })).toBeVisible({
    timeout: 20_000,
  });
  expect(await page.evaluate(() => Reflect.get(window, "__samePage"))).toBe(true);
});

test("a computer that asks first gets a request only when it is opened, and its row says so", async ({
  page,
}) => {
  await signIn(page);
  await computerRow(page, home).click();
  await expect(spaceRow(page, "alpha")).toBeVisible({ timeout: 20_000 });
  await expect(computerRow(page, other)).toBeVisible();
  await expect(branch(page, other).locator('[data-slot="computer-note"]')).toHaveText(
    "Not approved",
  );
  await expect(branch(page, other).getByRole("button")).toHaveCount(0);
  // A computer that answered can be given a Bot from any page.
  await expect(page.locator('[data-slot="computer-surface"][data-connected="true"]')).toBeVisible();
  await expect(page.locator('[data-slot="bots-empty-new"]')).toBeVisible({ timeout: 20_000 });
  await sidebarOf(page).getByRole("link", { name: "Tasks" }).click();
  await expect(page.locator('[data-slot="bots-empty-new"]')).toBeVisible();
  expect(pendingRequests()).toEqual([]);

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

  await page.goto(site.entry);
  await expect(homeHeading(page)).toBeVisible();
  expireRequests();
  // Longer than the polling interval and the reconnect after it.
  await page.waitForTimeout(12_000);
  expect(asked().filter((code) => !first.includes(code))).toEqual([]);

  // The browser now holds a key for that computer, which is not yet trust.
  await page.reload();
  await expect(homeHeading(page)).toBeVisible();
  await expect(branch(page, other)).toBeVisible();
  await expect(branch(page, other).locator('[data-slot="computer-note"]')).toHaveText(
    "Not approved",
    {
      timeout: 20_000,
    },
  );
  await expect(page.locator('[data-slot="bots-add-button"]')).toHaveCount(0);
  await expect(branch(page, other).getByRole("button")).toHaveCount(0);
  expect(asked().filter((code) => !first.includes(code))).toEqual([]);

  // Even a remembered address cannot speak for the person when the stored key is unapproved.
  await computerRow(page, home).click();
  await expect(spaceRow(page, "alpha")).toBeVisible({ timeout: 20_000 });
  await page.evaluate((environmentId) => {
    const key = Object.keys(localStorage).find((item) => item.startsWith("sigo:last-location:"));
    if (!key) throw new Error("Expected the last computer to be recorded.");
    localStorage.setItem(key, JSON.stringify({ kind: "computer", environmentId }));
  }, other.target.environmentId);
  await page.goto(site.entry);
  await expect(homeHeading(page)).toBeVisible({ timeout: 20_000 });
  expect(asked().filter((code) => !first.includes(code))).toEqual([]);

  await computerRow(page, other).click();
  await expect
    .poll(() => asked().filter((code) => !first.includes(code)), { timeout: 20_000 })
    .toHaveLength(1);
});

test("a Cloud computer with a key is left asleep until opened", async ({ page }) => {
  await signIn(page);
  await computerRow(page, home).click();
  await expect(spaceRow(page, "alpha")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-slot="computer-surface"][data-connected="true"]')).toBeVisible();
  await sidebarOf(page).getByRole("link", { name: "Tasks" }).click();
  await expect(branch(page, home).getByRole("button", { name: /^Spaces on / })).toBeVisible({ timeout: 20_000 });
  // The display copy is written after the computer first answers.
  await page.waitForTimeout(2_000);

  // The Service identifies this computer as Cloud. Use the same real Relay and device key.
  await page.route("**/v1/account/environments", async (route) => {
    const response = await route.fetch();
    const listed = z
      .object({
        environments: z.array(z.looseObject({ id: z.string() })),
        quota: z.number(),
      })
      .parse(await response.json());
    const environments = listed.environments.map((computer) =>
      computer.id === home.target.environmentId
        ? { ...computer, origin: { kind: "cloud" } }
        : computer,
    );
    await route.fulfill({ response, json: { ...listed, environments } });
  });
  // The browser reads an account token to open a channel for a computer.
  let connections = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/auth/token") connections++;
  });
  await page.reload();
  const spaces = branch(page, home).getByRole("button", { name: /^Spaces on / });
  await expect(spaces).toBeVisible({ timeout: 20_000 });
  await spaces.click();
  await expect(spaceRow(page, "alpha")).toBeVisible();
  expect(connections).toBe(0);
  await computerRow(page, home).click();
  await expect(page.getByRole("list", { name: "Terminals" }).getByRole("link")).toHaveCount(2, {
    timeout: 20_000,
  });
  expect(connections).toBeGreaterThan(0);
});

test("a last place that is gone leads to the first-use page", async ({ page }) => {
  await signIn(page);
  await computerRow(page, home).click();
  await spaceRow(page, "beta").click({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "beta" })).toBeVisible();

  await page.goto("about:blank");
  await writeSpaces(core.socketPath, [space("alpha", "t7")]);
  await page.goto(site.entry);
  await expect(homeHeading(page)).toBeVisible({ timeout: 20_000 });
  expect(new URL(page.url()).pathname).toBe("/");
  await writeSpaces(core.socketPath, [space("alpha", "t7"), space("beta", second)]);
});

test("a last place on a core that is gone leads home, and its own link says so", async ({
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
  await expect(homeHeading(page)).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => new URL(page.url()).pathname).toBe("/");

  gone.searchParams.set("core", "gone");
  await page.goto(gone.href);
  await expect(page.getByText("This Space is closed.")).toBeVisible({ timeout: 20_000 });
});

test("a Space that closes after the return says so instead of leading home", async ({ page }) => {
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
  await page.locator('[data-slot="sidebar-veil"]').click({ position: { x: 360, y: 400 } });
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
  await expect(homeHeading(page)).toBeVisible({ timeout: 20_000 });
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
  await expect(homeHeading(page)).toBeVisible({ timeout: 20_000 });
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
