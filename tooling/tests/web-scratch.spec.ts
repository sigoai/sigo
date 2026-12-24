import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { axeViolations } from "./axe-check.ts";
import { cleanUp, coreRpc, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { TOGGLE_SCRATCH_KEY } from "./scratch-chord.ts";
import {
  enterSpace,
  input,
  observing,
  openComputerPage,
  panes,
  running,
  startLoggedProgram,
  terminal,
} from "./web-space-page.ts";
import { space, splitSpace, storedSpaces, writeSpaces } from "./web-spaces.ts";

// The Scratch terminal in the browser (decision 0113, SIGO-1286), on a real isolated core behind the
// local Relay.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let linked: LinkedEnvironment;
let pages: Page[] = [];

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-scratch-");
  core = await startCore(join(root, "core"), "web-scratch-probe");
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
const sheet = (page: Page) => page.locator('[data-slot="scratch-sheet"]');
const read = (path: string) => (existsSync(path) ? readFileSync(path, "utf8").trim() : "");

async function openSpace(browser: Browser, name = "work"): Promise<Page> {
  const page = await openComputerPage(browser, linked);
  pages.push(page);
  await enterSpace(page, name);
  return page;
}

async function takePane(page: Page) {
  await expect(observing(panes(page).first())).toBeVisible({ timeout: 20_000 });
  await terminal(panes(page).first()).click();
  await expect(observing(panes(page).first())).toHaveCount(0);
}

async function openScratch(page: Page) {
  await page.keyboard.press(TOGGLE_SCRATCH_KEY);
  await expect(input(sheet(page))).toBeFocused({ timeout: 20_000 });
  await expect(sheet(page).getByRole("status").filter({ hasText: /./ })).toHaveCount(0, {
    timeout: 20_000,
  });
}

/** The Scratch terminals of the core, by the label that the Desktop app also finds them with. */
async function scratches(): Promise<string[]> {
  const { result } = await coreRpc(core.socketPath, "terminal.list", { all: true });
  const { terminals } = result as { terminals: { labels?: Record<string, string> }[] };
  return terminals.flatMap(({ labels }) => labels?.["sigo.scratch"] ?? []);
}

let shells = 0;
/** The process id of the shell in Scratch, which writes it to a file. */
async function shellOf(page: Page): Promise<string> {
  shells += 1;
  const file = join(root, `shell-${shells}.pid`);
  await page.keyboard.type(`echo $$ > ${file}\n`);
  await expect.poll(() => read(file), { timeout: 20_000 }).toMatch(/^\d+$/);
  return file;
}

test("Scratch opens over the panes, runs on while hidden, and gives the keyboard back", async ({
  browser,
}) => {
  const program = startProgram();
  await writeSpaces(core.socketPath, [space("work", program.address)]);
  const page = await openSpace(browser);
  await takePane(page);
  await page.keyboard.type("before ");
  await expect.poll(program.received).toBe("before ");
  await page.waitForTimeout(500);
  const sizes = program.sizes();

  await openScratch(page);
  const shell = await shellOf(page);
  await recordDesignShot(page, { board: "ScratchTerminal", state: { scratch: "open" } });
  expect(await axeViolations(page, '[data-slot="scratch-sheet"]')).toEqual([]);
  await page.keyboard.press(TOGGLE_SCRATCH_KEY);
  await expect(sheet(page)).toBeHidden();
  await expect(input(panes(page).first())).toBeFocused();
  expect(running(shell)).toBe(true);
  await page.keyboard.type("after");
  await expect.poll(program.received).toBe("before after");

  // The same shell, with the keyboard, without a click.
  await openScratch(page);
  expect(read(await shellOf(page))).toBe(read(shell));

  // Larger and back, and with the edge: the panes under it keep their size.
  await sheet(page).getByRole("button", { name: "Make larger" }).click();
  await recordDesignShot(page, { board: "ScratchTerminal", state: { scratch: "zoomed" } });
  await sheet(page).getByRole("button", { name: "Make smaller" }).click();
  const grip = page.getByRole("separator", { name: "Scratch height" });
  const before = (await sheet(page).boundingBox())!.height;
  await grip.focus();
  await page.keyboard.press("ArrowUp");
  await expect.poll(async () => (await sheet(page).boundingBox())!.height).toBe(before + 24);
  await page.waitForTimeout(500);
  expect(program.sizes()).toEqual(sizes);

  // `exit` closes it, and the next one is a new shell.
  await terminal(sheet(page)).click();
  await page.keyboard.type("exit\n");
  await expect(sheet(page)).toHaveCount(0);
  await expect(input(panes(page).first())).toBeFocused();
  await openScratch(page);
  expect(read(await shellOf(page))).not.toBe(read(shell));
  await page.keyboard.type("exit\n");
  await expect(sheet(page)).toHaveCount(0);
});

test("two browsers get the same Scratch for one folder", async ({ browser }) => {
  const program = startProgram();
  await writeSpaces(core.socketPath, [space("work", program.address)]);
  const [one, two] = [await openSpace(browser), await openSpace(browser)];
  await takePane(one);
  await openScratch(one);
  const shell = read(await shellOf(one));
  await terminal(panes(two).first()).click();
  await openScratch(two);
  expect(read(await shellOf(two))).toBe(shell);
  expect(await scratches()).toHaveLength(1);
  await two.keyboard.type("exit\n");
  await expect(sheet(one)).toHaveCount(0);
  await expect(sheet(two)).toHaveCount(0);
});

test("a Scratch that another browser made a pane is no longer the Scratch here", async ({
  browser,
}) => {
  const program = startProgram();
  await writeSpaces(core.socketPath, [space("work", program.address)]);
  const [one, two] = [await openSpace(browser), await openSpace(browser)];
  await takePane(one);
  await openScratch(one);
  const shell = read(await shellOf(one));
  await terminal(panes(two).first()).click();
  await openScratch(two);
  await sheet(two)
    .getByRole("button", { name: /^Open as pane/ })
    .click();
  await expect(panes(two)).toHaveCount(2);

  await expect(sheet(one)).toHaveCount(0);
  await expect(panes(one)).toHaveCount(2);
  await terminal(panes(one).first()).click();
  await openScratch(one);
  expect(read(await shellOf(one))).not.toBe(shell);
  await one.keyboard.type("exit\n");
  await expect(sheet(one)).toHaveCount(0);
});

test("Scratch is in no list until it opens as a pane", async ({ browser }) => {
  const [first, second] = [startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [splitSpace("work", first.address, second.address)]);
  const page = await openSpace(browser);
  await takePane(page);
  await openScratch(page);
  const shell = await shellOf(page);

  const overview = await openComputerPage(browser, linked);
  pages.push(overview);
  const listed = overview.getByRole("list", { name: "Terminals" }).getByRole("link");
  await expect(listed.filter({ hasText: first.address })).toBeVisible({ timeout: 20_000 });
  const count = await listed.count();
  await expect(page.locator('[data-slot="inbox-row"]')).toHaveCount(0);

  // The key belongs to the pane while the pane has the keyboard.
  await terminal(panes(page).first()).click();
  await page.keyboard.press("Meta+Enter");
  await page.waitForTimeout(500);
  await expect(panes(page)).toHaveCount(2);

  await terminal(sheet(page)).click();
  if (process.platform === "darwin") await page.keyboard.press("Meta+Enter");
  else
    await sheet(page)
      .getByRole("button", { name: /^Open as pane/ })
      .click();
  await expect(panes(page)).toHaveCount(3);
  await expect(sheet(page)).toHaveCount(0);
  const placed = page.locator('[data-slot="pane"][data-focused="true"]');
  await expect(input(placed)).toBeFocused();
  expect(read(await shellOf(page))).toBe(read(shell));
  await expect.poll(scratches).toEqual([]);
  await expect(listed).toHaveCount(count + 1);
  const [stored] = await storedSpaces(core.socketPath);
  expect(JSON.stringify(stored)).toContain('"type":"row"');

  // The next Scratch of the folder is another shell.
  await openScratch(page);
  expect(read(await shellOf(page))).not.toBe(read(shell));
  await page.keyboard.type("exit\n");
  await expect(sheet(page)).toHaveCount(0);
});

test("the menu beside the new tab button opens Scratch", async ({ browser }) => {
  const program = startProgram();
  await writeSpaces(core.socketPath, [space("work", program.address)]);
  const page = await openSpace(browser);
  await page.getByRole("button", { name: "Start an agent or Scratch" }).click();
  await page.getByRole("menuitem", { name: /^Scratch terminal/ }).click();
  await expect(input(sheet(page))).toBeFocused({ timeout: 20_000 });
  await sheet(page).getByRole("button", { name: "Hide" }).click();
  await expect(input(panes(page).first())).toBeFocused();
});
