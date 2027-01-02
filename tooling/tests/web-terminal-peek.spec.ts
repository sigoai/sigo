import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Page } from "@playwright/test";

import { axeViolations } from "./axe-check.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import {
  enterSpace,
  front,
  input,
  observing,
  openComputerPage,
  panes,
  spaceRow,
  startLoggedProgram,
  tabs,
  terminal,
} from "./web-space-page.ts";
import { space, splitSpace, storedSpaces, writeSpaces } from "./web-spaces.ts";
import { paste } from "./web-terminal-page.ts";

// A terminal that no pane shows, in a peek over the panes (decisions 0081 and 0184, SIGO-1286), on a
// real isolated core behind the local Relay.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let linked: LinkedEnvironment;
let pages: Page[] = [];

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-peek-");
  core = await startCore(join(root, "core"), "web-peek-probe");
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
const peek = (page: Page) => page.locator('[data-slot="terminal-peek"]');

/** A page on the Space `work`, whose first pane has control. */
async function openWork(browser: Browser): Promise<Page> {
  const page = await openComputerPage(browser, linked);
  pages.push(page);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await enterSpace(page, "work");
  const pane = panes(page).first();
  await expect(observing(pane)).toBeVisible({ timeout: 20_000 });
  await terminal(pane).click();
  await expect(observing(pane)).toHaveCount(0);
  return page;
}

/** Goes to the address of a terminal inside the page, as a row of the Inbox does. */
async function open(page: Page, address: string) {
  const { pathname, searchParams } = new URL(page.url());
  const service = new URLSearchParams({ service: searchParams.get("service") ?? "" });
  const [computer, space] = pathname.split("/spaces/");
  const path = `${computer}/terminals/${space?.split("/")[0]}/${address}?${service}`;
  await page.evaluate((to) => {
    window.history.pushState({}, "", to);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);
}

test("a peek observes without a new size, and a key, a paste or a click takes control", async ({
  browser,
}) => {
  const [first, second, loose] = [startProgram(), startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [splitSpace("work", first.address, second.address)]);
  const page = await openWork(browser);
  await page.waitForTimeout(500);
  const [stored, sizes] = [await storedSpaces(core.socketPath), first.sizes()];
  const started = loose.sizes();
  expect(started).toHaveLength(1);

  const takes = [
    () => page.keyboard.type("k"),
    () => paste(page, "pasted"),
    () => terminal(peek(page)).click(),
  ];
  for (const [index, take] of takes.entries()) {
    await open(page, loose.address);
    await expect(peek(page).getByText("Observing. Type to take over.")).toBeVisible({
      timeout: 20_000,
    });
    await expect(input(peek(page))).toBeFocused();
    await page.waitForTimeout(500);
    const before = loose.sizes();
    if (index === 0) {
      expect(before).toEqual(started);
      await recordDesignShot(page, { board: "TerminalPeek", state: { peek: "observing" } });
      expect(await axeViolations(page, '[data-slot="terminal-peek"]')).toEqual([]);
    }
    await take();
    await expect(peek(page).getByText("Observing. Type to take over.")).toHaveCount(0);
    if (index === 0) await expect.poll(() => loose.sizes().length).toBe(2);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await expect(peek(page)).toHaveCount(0);
    await expect(input(panes(page).first())).toBeFocused();
  }
  await expect.poll(loose.received).toContain("k");
  expect(loose.received()).toContain("pasted");
  expect(await storedSpaces(core.socketPath)).toEqual(stored);
  // The program in the pane never saw another size than that of its pane.
  expect(new Set(first.sizes())).toEqual(new Set(sizes));
});

test("Escape leaves an observed peek, and belongs to the program after a key", async ({
  browser,
}) => {
  const [placed, loose] = [startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [space("work", placed.address)]);
  const page = await openWork(browser);
  await open(page, loose.address);
  await expect(input(peek(page))).toBeFocused({ timeout: 20_000 });
  await expect(peek(page).getByText("Observing. Type to take over.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(peek(page)).toHaveCount(0);
  await expect(input(panes(page).first())).toBeFocused();
  expect(loose.received()).toBe("");

  await page.goBack();
  await open(page, loose.address);
  await expect(peek(page).getByText("Observing. Type to take over.")).toBeVisible({
    timeout: 20_000,
  });
  await page.keyboard.type("a");
  await expect.poll(loose.received).toBe("a");
  await page.keyboard.press("Escape");
  await expect.poll(loose.received).toBe("a\u001b");
  await expect(peek(page)).toBeVisible();

  // A reload shows it again, and opening its tab, its Space or a terminal with a pane leaves it.
  await page.reload();
  await expect(peek(page)).toBeVisible({ timeout: 20_000 });
  await front(page).click();
  await expect(peek(page)).toHaveCount(0);
  await expect(input(panes(page).first())).toBeFocused();
  await open(page, loose.address);
  await expect(peek(page)).toBeVisible({ timeout: 20_000 });
  await spaceRow(page, "work").click();
  await expect(peek(page)).toHaveCount(0);
  await expect(input(panes(page).first())).toBeFocused();
  await open(page, loose.address);
  await expect(peek(page)).toBeVisible({ timeout: 20_000 });
  await open(page, placed.address);
  await expect(peek(page)).toHaveCount(0);
  await expect(panes(page)).toHaveCount(1);
});

test("a peek stays when another device changes the layout, and becomes a pane", async ({
  browser,
}) => {
  const [one, two, loose] = [startProgram(), startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [space("work", one.address, two.address)]);
  const page = await openWork(browser);
  await open(page, loose.address);
  await expect(peek(page).getByText("Observing. Type to take over.")).toBeVisible({
    timeout: 20_000,
  });
  await writeSpaces(core.socketPath, [space("work", one.address)]);
  await expect(tabs(page)).toHaveCount(1);
  await expect(peek(page)).toBeVisible();
  await peek(page)
    .getByRole("button", { name: /^Open as pane/ })
    .click();
  await expect(peek(page)).toHaveCount(0);
  await expect(panes(page)).toHaveCount(2);
  await expect(input(page.locator('[data-slot="pane"][data-focused="true"]'))).toBeFocused();
  await page.keyboard.type("here");
  await expect.poll(loose.received).toBe("here");
});

test("the Command palette opens a terminal without a pane in a peek, with the keyboard", async ({
  browser,
}) => {
  const [placed, loose] = [startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [space("work", placed.address)]);
  const page = await openWork(browser);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+Shift+K");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("combobox").fill(loose.name);
  await expect(palette.getByRole("option", { name: loose.name }).first()).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(peek(page).getByText("Observing. Type to take over.")).toBeVisible({
    timeout: 20_000,
  });
  await expect(input(peek(page))).toBeFocused();
  await page.keyboard.type("p");
  await expect.poll(loose.received).toBe("p");
  expect(placed.received()).toBe("");
});

test("closing a peek gives the terminal its size back at once", async ({ browser }) => {
  const [placed, loose] = [startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [space("work", placed.address)]);
  const page = await openWork(browser);
  await expect.poll(() => loose.sizes().length).toBe(1);
  const [started] = loose.sizes();
  await open(page, loose.address);
  await expect(peek(page).getByText("Observing. Type to take over.")).toBeVisible({
    timeout: 20_000,
  });
  await page.keyboard.type("k");
  await expect.poll(loose.received).toBe("k");
  await expect.poll(() => loose.sizes().at(-1)).not.toBe(started);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(peek(page)).toHaveCount(0);
  // Only a connection that was lost keeps control and size, for 10 seconds (ADR-0095).
  await expect.poll(() => loose.sizes().at(-1), { timeout: 4_000 }).toBe(started);
});
