import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import { shapeSecureInboxRelay, useRelayProxy } from "./secure-inbox-relay-proxy.ts";
import { sidebarOf } from "./web-shell-page.ts";
import {
  enterSpace,
  front,
  input,
  notice,
  observing,
  openComputerPage,
  panes,
  startLoggedProgram,
  tabs,
  terminal,
} from "./web-space-page.ts";
import { space, splitSpace, storedSpaces, writeSpaces } from "./web-spaces.ts";
import { MAC_CHROME, WINDOWS_CHROME } from "./web-terminal-program.ts";

// The keys of the browser workbench and its Command palette (SIGO-1284), on a real isolated core
// behind the local Relay. The program in the terminal logs every byte that it gets, so a key that
// the workbench takes must not be in its log. Whether a real browser gives a key to the page cannot
// be seen here: Playwright sends keys to the page, past the browser's own.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

const KEYBOARDS = [
  {
    name: "macOS",
    userAgent: MAC_CHROME,
    newTab: "Meta+Alt+t",
    closePane: "Meta+Alt+x",
    firstTab: "Meta+Alt+Digit1",
    secondTab: "Meta+Alt+Digit2",
    splitRight: "Meta+d",
    paneLeft: "Meta+Control+ArrowLeft",
    paneRight: "Meta+Control+ArrowRight",
    palette: "Meta+k",
    splitLabel: "\u2318D",
  },
  {
    name: "Windows",
    userAgent: WINDOWS_CHROME,
    newTab: "Control+Shift+H",
    closePane: "Control+Shift+Backspace",
    firstTab: "Control+Shift+Digit1",
    secondTab: "Control+Shift+Digit2",
    splitRight: "Control+Shift+O",
    paneLeft: "Control+Shift+ArrowLeft",
    paneRight: "Control+Shift+ArrowRight",
    palette: "Control+Shift+K",
    splitLabel: "Ctrl+Shift+O",
  },
] as const;
const [MAC] = KEYBOARDS;

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let linked: LinkedEnvironment;
let pages: Page[] = [];

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-keys-");
  core = await startCore(join(root, "core"), "web-keys-probe");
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
const pane = (page: Page, id: string) => page.locator(`[data-pane-id="${id}"]`);
const palette = (page: Page) => page.getByRole("dialog", { name: "Command palette" });
const search = (page: Page) => palette(page).getByRole("combobox");
const option = (page: Page, name: string | RegExp) =>
  palette(page).getByRole("option", { name }).first();

async function openPage(browser: Browser, userAgent: string = MAC.userAgent) {
  const page = await openComputerPage(browser, linked, userAgent);
  pages.push(page);
  return page;
}

async function takeControl(page: Page, paneId: string) {
  const box = pane(page, paneId);
  await expect(observing(box)).toBeVisible({ timeout: 20_000 });
  await terminal(box).click();
  await expect(observing(box)).toHaveCount(0);
}

for (const keys of KEYBOARDS)
  test(`${keys.name}: tabs, splits and focus follow the keys, and the program gets none of them`, async ({
    browser,
  }) => {
    const [first, second] = [startProgram(), startProgram()];
    await writeSpaces(core.socketPath, [space("work", first.address, second.address)]);
    const page = await openPage(browser, keys.userAgent);
    await enterSpace(page, "work");
    await takeControl(page, "work-tab-0-pane");
    await page.keyboard.type("a");
    await expect.poll(first.received).toBe("a");

    await page.keyboard.press(keys.secondTab);
    await expect(front(page)).toHaveAttribute("id", "layout-tab-work-tab-1");
    await page.keyboard.press(keys.firstTab);
    await expect(front(page)).toHaveAttribute("id", "layout-tab-work-tab-0");
    await expect(input(page)).toBeFocused();
    await page.keyboard.type("b");
    await expect.poll(first.received).toBe("ab");

    await page.keyboard.press(keys.splitRight);
    await expect(panes(page)).toHaveCount(2);
    const added = page.locator('[data-slot="pane"][data-focused="true"]:visible');
    await expect(added).not.toHaveAttribute("data-pane-id", "work-tab-0-pane");
    await expect(input(added)).toBeFocused();
    await page.keyboard.press(keys.paneLeft);
    await expect(input(pane(page, "work-tab-0-pane"))).toBeFocused();
    await page.keyboard.type("c");
    await expect.poll(first.received).toBe("abc");
    // There is nothing more on the left. The key still is not for the program.
    await page.keyboard.press(keys.paneLeft);
    await page.keyboard.press(keys.paneRight);
    await expect(added).not.toHaveAttribute("data-pane-id", "work-tab-0-pane");
    await page.keyboard.press(keys.closePane);
    await expect(panes(page)).toHaveCount(1);
    await expect(notice(page)).toBeVisible();
    await expect(input(page)).toBeFocused();
    await page.keyboard.type("d");
    await expect.poll(first.received).toBe("abcd");

    await page.keyboard.press(keys.newTab);
    await expect(tabs(page)).toHaveCount(3);
    await expect(input(page)).toBeFocused();
    // The only pane of a tab takes its tab with it.
    await page.keyboard.press(keys.closePane);
    await expect(tabs(page)).toHaveCount(2);
    await expect
      .poll(async () => (await storedSpaces(core.socketPath))[0]?.tabs.map(({ id }) => id))
      .toEqual(["work-tab-0", "work-tab-1"]);

    // Keys without a Command are the program's.
    await page.keyboard.press(keys.firstTab);
    await expect(input(page)).toBeFocused();
    await page.keyboard.press("Control+b");
    await page.keyboard.press("ArrowLeft");
    await expect.poll(first.received).toBe("abcd\u0002\u001b[D");
    expect(second.received()).toBe("");
  });

test("a composition keeps the keys of the workbench", async ({ browser }) => {
  const program = startProgram();
  await writeSpaces(core.socketPath, [space("work", program.address)]);
  const page = await openPage(browser);
  await enterSpace(page, "work");
  await takeControl(page, "work-tab-pane");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", {
    text: "\u4f60",
    selectionStart: 1,
    selectionEnd: 1,
  });
  await page.keyboard.press(MAC.splitRight);
  await page.keyboard.press(MAC.newTab);
  await page.keyboard.press(MAC.palette);
  await page.waitForTimeout(500);
  await expect(palette(page)).toHaveCount(0);
  await expect(panes(page)).toHaveCount(1);
  await expect(tabs(page)).toHaveCount(1);
  await cdp.send("Input.insertText", { text: "\u4f60\u597d" });
  await expect.poll(program.received).toBe("\u4f60\u597d");
  await page.keyboard.press(MAC.splitRight);
  await expect(panes(page)).toHaveCount(2);
});

test("the palette finds a terminal, runs a Command and gives the keyboard back", async ({
  browser,
}) => {
  const [first, second, other] = [startProgram(), startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [
    splitSpace("work", first.address, second.address),
    space("notes", other.address),
  ]);
  const page = await openPage(browser);
  await enterSpace(page, "work");
  await takeControl(page, "work-pane-0");

  await page.keyboard.press(MAC.palette);
  await expect(search(page)).toBeFocused();
  await page.keyboard.type("lost");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);
  await expect(input(pane(page, "work-pane-0"))).toBeFocused();
  // The key that opens it also closes it.
  await page.keyboard.press(MAC.palette);
  await expect(search(page)).toBeFocused();
  await page.keyboard.press(MAC.palette);
  await expect(palette(page)).toHaveCount(0);
  await page.keyboard.type("a");
  await expect.poll(first.received).toBe("a");

  await page.keyboard.press(MAC.palette);
  await search(page).fill("split right");
  await expect(option(page, /Split right/)).toContainText(MAC.splitLabel);
  await page.keyboard.press("Enter");
  await expect(panes(page)).toHaveCount(3);

  await page.keyboard.press(MAC.palette);
  await search(page).fill("notes");
  await expect(option(page, /notes/)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(front(page)).toHaveAttribute("id", "layout-tab-notes-tab");

  // Where the person was comes first, and the place that shows now is not offered.
  await page.keyboard.press(MAC.palette);
  const recent = palette(page).getByRole("group", { name: "Recent" });
  await expect(recent.getByRole("option").first()).toBeVisible();
  await expect(recent.getByRole("option", { name: /Split right/ })).toBeVisible();
  await expect(palette(page).locator('[data-kind="space"]')).toHaveText(/^work/);
  await recordDesignShot(page, {
    board: "DeskPalette",
    state: { view: "empty" },
    theme: "light",
  });
  await search(page).fill("program");
  await expect(option(page, /program/)).toBeVisible();
  await recordDesignShot(page, {
    board: "DeskPalette",
    state: { view: "results" },
    theme: "light",
  });
  expect(first.received(), "the program got none of the search").toBe("a");
  expect(second.received()).toBe("");
});

test("searching needs no connection: it finds what the browser saw last", async ({ browser }) => {
  const program = startProgram();
  await writeSpaces(core.socketPath, [space("work", program.address)]);
  const relay = await shapeSecureInboxRelay(linked.site.service.relayOrigin, 0);
  const page = await openPage(browser);
  await useRelayProxy(page.context(), linked.site.service.origin, relay);
  await page.reload();
  await enterSpace(page, "work");
  await expect.poll(() => relay.flights.length).toBeGreaterThan(0);
  // The copy for the next visit is written a moment after the page has the places.
  await page.waitForTimeout(3_000);
  relay.drop();
  await page.goto(linked.site.entry);
  await expect(sidebarOf(page)).toBeVisible();
  await page.keyboard.press(MAC.palette);
  await search(page).fill("work");
  await expect(palette(page).locator('[data-kind="space"]')).toContainText("work");
  await search(page).fill("program");
  await expect(palette(page).locator('[data-kind="terminal"]').first()).toBeVisible();
  await page.context().close();
  await relay.close();
});
