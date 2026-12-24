import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { sidebarOf } from "./web-shell-page.ts";
import { space, storedSpaces, writeSpaces } from "./web-spaces.ts";

// The tabs of a Space in the browser (ADR-0098, SIGO-1280), on a real isolated core behind the local
// Relay. Splits have their own spec.

/** Writes its process id to `argv[1].pid` and every byte it reads to `argv[1]`. */
const PROGRAM = `
import os, sys, tty
log = sys.argv[1]
tty.setraw(0)
with open(log + ".pid", "w") as out: out.write(str(os.getpid()))
os.write(1, b"READY " + os.path.basename(log).encode())
while True:
    data = os.read(0, 65536)
    if not data: break
    with open(log, "ab") as out: out.write(data)
`;

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let linked: LinkedEnvironment;
let pages: Page[] = [];
let programs = 0;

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

const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");

/** Whether the process whose id is in this file runs. */
function running(pidFile: string): boolean {
  const pid = Number(read(pidFile).trim() || Number.NaN);
  if (!Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function startProgram() {
  if (!core.runChild) throw new Error("The real core starts terminals.");
  programs += 1;
  const log = join(root, `program-${programs}`);
  const address = core.runChild(null, `program-${programs}`, ["python3", "-c", PROGRAM, log]);
  return { address, received: () => read(log), running: () => running(`${log}.pid`) };
}

async function openComputer(browser: Browser): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  pages.push(page);
  await linked.signIn(page);
  await page.goto(linked.remoteHref);
  return page;
}

const spaceRow = (page: Page, name: string) =>
  sidebarOf(page).locator(`[data-slot="space-row"][data-space-id="${name}"]`);
const tabs = (page: Page) => page.getByRole("tab");
const front = (page: Page) => page.getByRole("tab", { selected: true });
const observing = (page: Page) => page.getByRole("status").filter({ hasText: "Observing" });
const input = (page: Page) => page.getByRole("textbox", { name: "Terminal input" });
const terminal = (page: Page) => page.getByRole("region", { name: "Terminal screen" });
const notice = (page: Page) => page.locator('[data-slot="close-notice"]');

async function openSpace(browser: Browser, name: string): Promise<Page> {
  const page = await openComputer(browser);
  await spaceRow(page, name).click({ timeout: 20_000 });
  await expect(tabs(page).first()).toBeVisible({ timeout: 20_000 });
  return page;
}

test("a new tab takes the keyboard; closing it can be undone, and later ends its program", async ({
  browser,
}) => {
  await writeSpaces(core.socketPath, [space("alpha", "t7")]);
  const page = await openSpace(browser, "alpha");
  await expect(observing(page)).toBeVisible({ timeout: 20_000 });

  await page.getByRole("button", { name: "New terminal in alpha" }).click();
  await expect(tabs(page)).toHaveCount(2);
  await expect(page).toHaveURL(/layoutTab=tb/);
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

test("a link to a closed tab opens its Space and says so", async ({ browser }) => {
  await writeSpaces(core.socketPath, [space("alpha", "t7")]);
  const page = await openSpace(browser, "alpha");
  await expect(page).toHaveURL(/layoutTab=alpha-tab/);
  const link = new URL(page.url());
  link.searchParams.set("layoutTab", "gone");
  await page.goto(link.href);
  await expect(page.getByText("That tab is closed.")).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/layoutTab=alpha-tab/);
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
  await page.getByRole("button", { name: "New Space" }).click({ timeout: 20_000 });
  await expect(tabs(page)).toHaveCount(1, { timeout: 20_000 });
  await expect(input(page)).toBeFocused();
  await expect(sidebarOf(page).locator('[data-slot="space-row"]')).toHaveCount(1);
});
