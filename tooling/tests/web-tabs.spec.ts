import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { sidebarOf } from "./web-shell-page.ts";
import {
  enterSpace,
  front,
  input,
  notice,
  observing,
  openComputerPage,
  running,
  spaceRow,
  startLoggedProgram,
  tabs,
  terminal,
} from "./web-space-page.ts";
import { space, storedSpaces, writeSpaces } from "./web-spaces.ts";
import { gitRunner, repository } from "./worktree-entry-fixture.ts";

// The tabs of a Space in the browser (ADR-0098, SIGO-1280), on a real isolated core behind the local
// Relay. Splits have their own spec.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let linked: LinkedEnvironment;
let pages: Page[] = [];

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-tabs-");
  core = await startCore(join(root, "core"), "web-tabs-probe");
  linked = await startLinkedEnvironment({ browser, root, coreSocket: core.socketPath });
});

test.afterEach(async () => {
  for (const page of pages.splice(0)) await page.context().close();
});

test.afterAll(async () => {
  await cleanUp(
    () => linked?.dispose(),
    () => core?.stop(),
  );
  rmSync(root, { recursive: true, force: true });
});

const startProgram = () => startLoggedProgram(core, root);
const openComputer = async (browser: Browser) => {
  const page = await openComputerPage(browser, linked);
  pages.push(page);
  return page;
};
const openSpace = async (browser: Browser, name: string) => {
  const page = await openComputer(browser);
  await enterSpace(page, name);
  return page;
};

test("a new tab takes the keyboard; closing it can be undone, and later ends its program", async ({
  browser,
}) => {
  await writeSpaces(core.socketPath, [space("alpha", "t7")]);
  const page = await openSpace(browser, "alpha");
  await expect(observing(page)).toBeVisible({ timeout: 20_000 });

  await page.getByRole("button", { name: "New in alpha" }).click();
  await page.getByRole("menuitem", { name: "Terminal", exact: true }).click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(page).toHaveURL(/tab=tb/);
  await expect(input(page)).toBeFocused();
  await expect(observing(page)).toHaveCount(0);
  const pidFile = join(root, "shell.pid");
  await page.keyboard.type(`echo $$ > ${pidFile}\n`);
  await expect.poll(() => running(pidFile), { timeout: 20_000 }).toBe(true);

  const created = page.url();
  await front(page).focus();
  await page.keyboard.press("Delete");
  await expect(tabs(page)).toHaveCount(1);
  await expect(notice(page)).toContainText("Closed");
  await expect
    .poll(async () => (await storedSpaces(core.socketPath))[0]?.tabs.map(({ id }) => id))
    .toEqual(["alpha-tab"]);
  expect(running(pidFile)).toBe(true);
  await page.getByRole("button", { name: "Undo close" }).click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(page).toHaveURL(created);
  await expect(notice(page)).toHaveCount(0);
  await page.waitForTimeout(6_000);
  expect(running(pidFile), "what came back runs on").toBe(true);

  await front(page).focus();
  await page.keyboard.press("Delete");
  await expect(notice(page)).toBeVisible();
  await page.mouse.move(5, 5);
  await expect(notice(page)).toHaveCount(0, { timeout: 10_000 });
  await expect.poll(() => running(pidFile), { timeout: 10_000 }).toBe(false);
});

test("only the tab in front has control, and going back to one takes it again", async ({
  browser,
}) => {
  const [first, second] = [startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [space("alpha", first.address, second.address)]);
  const page = await openSpace(browser, "alpha");
  await expect(observing(page)).toBeVisible({ timeout: 20_000 });
  await terminal(page).click();
  await expect(observing(page)).toHaveCount(0);
  await page.keyboard.type("one");
  await expect.poll(first.received).toBe("one");

  await tabs(page).nth(1).click();
  await expect(front(page)).toHaveAttribute("id", "layout-tab-alpha-tab-1");
  await expect(observing(page), "an open terminal is only observed").toBeVisible();
  await page.keyboard.type("lost");
  await terminal(page).click();
  await expect(observing(page)).toHaveCount(0);
  await page.keyboard.type("two");
  await expect.poll(second.received).toBe("two");
  expect(first.received()).toBe("one");

  await tabs(page).nth(0).click();
  await expect(input(page)).toBeFocused();
  await page.keyboard.type("!");
  await expect.poll(first.received).toBe("one!");
  expect(second.received()).toBe("two");

  // The address has the tab, so a reload and the back button show it again.
  await page.reload();
  await expect(front(page)).toHaveAttribute("id", "layout-tab-alpha-tab-0", { timeout: 20_000 });
  await page.goBack();
  await expect(front(page)).toHaveAttribute("id", "layout-tab-alpha-tab-1");
});

test("the create menu offers a named terminal and worktrees in Desktop order", async ({
  browser,
}) => {
  await writeSpaces(core.socketPath, [space("alpha", "t7")]);
  const page = await openSpace(browser, "alpha");
  await page.getByRole("button", { name: "New in alpha" }).click();
  const items = page.getByRole("menuitem");
  await expect(items.last()).toContainText("Open worktree…");
  await expect(items.nth(-2)).toContainText("New worktree…");
  await page.getByRole("menuitem", { name: "New terminal…" }).click();
  const dialog = page.getByRole("dialog", { name: "New terminal" });
  await dialog.getByRole("button", { name: "No agent", exact: true }).click();
  await dialog.getByRole("button", { name: "Options" }).click();
  await dialog.getByLabel("Name").fill("Release");
  await dialog.getByRole("button", { name: "Start terminal" }).click();
  await expect(front(page)).toHaveText("Release");
});

test("the computer and Space menus act on the row that opened them", async ({ browser }) => {
  const program = startProgram();
  await writeSpaces(core.socketPath, [space("alpha", program.address)]);
  const page = await openSpace(browser, "alpha");
  await sidebarOf(page)
    .locator('[data-slot="computer-branch"]')
    .getByRole("link")
    .first()
    .click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText(["New Space"]);
  await expect(page.getByRole("menuitem", { name: "New Space" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New Space or computer" }).click();
  await expect(page.getByRole("menuitem")).toHaveText(["New Space", "New computer…"]);
  await page.keyboard.press("Escape");
  await spaceRow(page, "alpha").click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText([
    "Rename",
    "Copy path",
    "New worktree… (Not a Git repository)",
    "Open worktree… (Not a Git repository)",
    "Close Space",
  ]);
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "Rename" }).fill("Release");
  await page.keyboard.press("Enter");
  await expect(spaceRow(page, "alpha")).toContainText("Release");
  await spaceRow(page, "alpha").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Close Space" }).click();
  await expect(spaceRow(page, "alpha")).toHaveCount(0);
  await page.getByRole("button", { name: "Undo close" }).click();
  await expect(spaceRow(page, "alpha")).toContainText("Release");

  // The menu closes before the new Space arrives from the computer.
  await sidebarOf(page)
    .locator('[data-slot="computer-branch"]')
    .getByRole("link")
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "New Space", exact: true }).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page).not.toHaveURL(/\/spaces\/[^/]+\/alpha(?:\?|$)/);
  await expect(page).toHaveURL(/\/spaces\/[^/]+\/[^/]+\?.*tab=/);
  await expect(input(page)).toBeFocused();
});

test("creating and removing a worktree from a Space keeps its branch and the main checkout", async ({
  browser,
}) => {
  const git = gitRunner(root);
  const { repo, target } = repository(root, git);
  const terminalId = core.runChild!(null, "repository", ["sleep", "3600"], repo);
  await writeSpaces(core.socketPath, [{ ...space("repo", terminalId), folder: repo }]);
  const page = await openSpace(browser, "repo");
  const original = spaceRow(page, "repo");
  await expect(original).toHaveAttribute("title", /main/, { timeout: 20_000 });
  await original.click({ button: "right" });
  await page.getByRole("menuitem", { name: "New worktree…" }).click();
  const picker = page.getByRole("dialog", { name: "New worktree" });
  await picker.getByLabel("Branch").fill("release");
  await picker.getByRole("button", { name: "Create worktree" }).click();
  const row = sidebarOf(page).locator('[data-slot="space-row"]').filter({ hasText: "release" });
  await expect(row).toBeVisible({ timeout: 20_000 });
  const checkout = realpathSync(target("release"));
  await page.getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "release" }).hover();
  await expect(page.getByRole("menuitem", { name: checkout, exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove worktree…" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(checkout);
  await dialog.getByRole("button", { name: "Remove worktree" }).click();
  await expect(row).toHaveCount(0);
  await expect(original).toBeVisible();
  expect(existsSync(checkout)).toBe(false);
  expect(git(repo, "branch", "--list", "release")).toContain("release");
  await expect
    .poll(async () => (await storedSpaces(core.socketPath)).map(({ id }) => id))
    .toEqual(["repo"]);
});

test("tabs follow the changes of another client", async ({ browser }) => {
  const [first, second, third] = [startProgram(), startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [space("alpha", first.address, second.address)]);
  const page = await openSpace(browser, "alpha");
  await expect(tabs(page)).toHaveCount(2);

  await writeSpaces(core.socketPath, [
    space("alpha", first.address, second.address, third.address),
  ]);
  await expect(tabs(page)).toHaveCount(3);
  await tabs(page).nth(2).click();
  await expect(front(page)).toHaveAttribute("id", "layout-tab-alpha-tab-2");
  await writeSpaces(core.socketPath, [space("alpha", first.address, second.address)]);
  await expect(tabs(page)).toHaveCount(2);
  await expect(front(page)).toHaveCount(1);
  await expect(page).not.toHaveURL(/alpha-tab-2/);
  await expect(page.getByText("That tab is closed.")).toHaveCount(0);

  await tabs(page).nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "Rename" }).fill("Release");
  await page.keyboard.press("Enter");
  await expect(tabs(page).nth(1)).toHaveText("Release");
  await expect
    .poll(async () => (await storedSpaces(core.socketPath))[0]?.tabs[1]?.name)
    .toBe("Release");
  expect(third.running(), "another client closed it, so this page ends nothing").toBe(true);
});

test("a copied Space address opens its opaque tab and survives refresh and history", async ({
  browser,
}) => {
  const first = startProgram();
  const second = startProgram();
  const named = space("a/b %2F", first.address, second.address);
  named.name = "Release";
  named.tabs[0]!.id = "true";
  named.tabs[1]!.id = "1e5";
  await writeSpaces(core.socketPath, [named]);
  const page = await openComputer(browser);
  const row = sidebarOf(page).getByRole("link", { name: "Release" });
  await expect(row).toBeVisible({ timeout: 20_000 });
  const url = new URL((await row.getAttribute("href"))!, page.url());
  expect(url.pathname).toMatch(/\/spaces\/[^/]+\/a%2Fb%20%252F$/);
  const service = url.searchParams.get("service")!;
  url.search = new URLSearchParams({ tab: "1e5", service }).toString();
  await page.goto(url.href);
  await expect(front(page)).toHaveAttribute("id", "layout-tab-1e5", { timeout: 20_000 });
  await expect(page).toHaveURL(url.href);
  await expect(page).toHaveTitle(/Release/);
  await page.reload();
  await expect(front(page)).toHaveAttribute("id", "layout-tab-1e5", { timeout: 20_000 });
  await tabs(page).first().click();
  await expect(page).toHaveURL(/tab=true(?:&|$)/);
  await page.goBack();
  await expect(page).toHaveURL(url.href);
  await expect(front(page)).toHaveAttribute("id", "layout-tab-1e5");
  await page.goForward();
  await expect(front(page)).toHaveAttribute("id", "layout-tab-true");
});

test("a link to a closed tab opens its Space and says so", async ({ browser }) => {
  await writeSpaces(core.socketPath, [space("alpha", "t7")]);
  const page = await openSpace(browser, "alpha");
  await expect(page).toHaveURL(/tab=alpha-tab/);
  const link = new URL(page.url());
  link.searchParams.set("tab", "gone");
  await page.goto(link.href);
  await expect(page.getByText("That tab is closed.")).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/tab=alpha-tab/);
});

test("the last tab closes its Space, and undo opens both again", async ({ browser }) => {
  const [first, second] = [startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [
    space("alpha", first.address),
    space("beta", second.address),
  ]);
  const page = await openSpace(browser, "beta");
  await page.getByRole("button", { name: "Close Shell" }).click();
  await expect(spaceRow(page, "beta")).toHaveCount(0);
  await expect(notice(page)).toContainText("beta closed too");
  await page.getByRole("button", { name: "Undo close" }).click();
  await expect(spaceRow(page, "beta")).toBeVisible();
  await expect(front(page)).toHaveText("Shell");
  await page.waitForTimeout(6_000);
  expect(second.running()).toBe(true);
});

test("a computer without Spaces starts one", async ({ browser }) => {
  await writeSpaces(core.socketPath, []);
  const page = await openComputer(browser);
  await expect(page.getByRole("heading", { name: "Put your agents to work" })).toBeVisible();
  await page.getByRole("button", { name: "New Space", exact: true }).click({ timeout: 20_000 });
  await expect(tabs(page)).toHaveCount(1, { timeout: 20_000 });
  await expect(input(page)).toBeFocused();
  await expect(sidebarOf(page).locator('[data-slot="space-row"]')).toHaveCount(1);
});
