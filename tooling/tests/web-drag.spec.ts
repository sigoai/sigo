import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import { cleanUp, startCore } from "./core-fixture.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import {
  enterSpace,
  front,
  input,
  observing,
  openComputerPage,
  panes,
  startLoggedProgram,
  tabs,
  terminal,
} from "./web-space-page.ts";
import { space, splitSpace, storedSpaces, writeSpaces, type StoredNode } from "./web-spaces.ts";

// Dragging panes and tabs in the browser (ADR-0098, SIGO-1280), on a real isolated core behind the
// local Relay. Where a pane may land is tested in crates/sigo-layout-machine.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let linked: LinkedEnvironment;
let pages: Page[] = [];

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-drag-");
  core = await startCore(join(root, "core"), "web-drag-probe");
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
const title = (page: Page, id: string) => pane(page, id).locator('[data-slot="pane-title"]');
const dropZone = (page: Page) => page.locator(".pane-drop-zone");
const ghost = (page: Page) => page.locator(".pane-drag-ghost");
const tab = (page: Page, id: string) =>
  page.locator(`[data-slot="layout-tab"][data-tab-id="${id}"]`);

const leaves = (node: StoredNode): StoredNode[] =>
  node.children ? node.children.flatMap(leaves) : [node];
/** The terminals of each tab of the first Space, as the core has them. */
const stored = async () =>
  (await storedSpaces(core.socketPath))[0]?.tabs.map((each) =>
    leaves(each.root).map(({ content }) => content?.terminal),
  );

async function openSpace(browser: Browser): Promise<Page> {
  const page = await openComputerPage(browser, linked);
  pages.push(page);
  await enterSpace(page, "work");
  return page;
}

/** Presses the pointer on `from` and moves it to a point of `to`, given as parts of its size. */
async function drag(page: Page, from: Locator, to: Locator, [x, y] = [0.5, 0.5]) {
  await from.hover();
  await page.mouse.down();
  const box = (await to.boundingBox())!;
  await page.mouse.move(box.x + box.width * x, box.y + box.height * y, { steps: 8 });
}

test("a pane goes into the place of another, or along an edge, and its program notices no more than a size", async ({
  browser,
}) => {
  const [first, second] = [startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [splitSpace("work", first.address, second.address)]);
  const page = await openSpace(browser);
  const [one, other] = [pane(page, "work-pane-0"), pane(page, "work-pane-1")];
  await expect(observing(one)).toBeVisible({ timeout: 20_000 });
  await terminal(one).click();
  await expect(observing(one)).toHaveCount(0);
  await expect(input(one)).toBeFocused();

  // Escape puts everything back, and no program hears the key.
  await drag(page, title(page, "work-pane-1"), one);
  await expect(dropZone(page)).toHaveAccessibleName("Swap with this pane");
  await expect(ghost(page)).toBeVisible();
  await expect(other.locator('[data-slot="pane-drag-source"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dropZone(page)).toHaveCount(0);
  await page.mouse.up();
  expect(await stored()).toEqual([[first.address, second.address]]);

  await drag(page, title(page, "work-pane-1"), one);
  await page.mouse.up();
  await expect.poll(stored).toEqual([[second.address, first.address]]);
  await expect(ghost(page)).toHaveCount(0);
  // Neither control nor the keyboard moved with it.
  await expect(one).toHaveAttribute("data-focused", "true");
  await expect(input(one)).toBeFocused();
  await expect(observing(other)).toBeVisible();

  const stage = page.locator('[data-slot="tab-stage"]:visible');
  await drag(page, title(page, "work-pane-0"), stage, [0.5, 0.99]);
  await expect(dropZone(page)).toHaveAccessibleName("Drop as a full-width row below the layout");
  await page.mouse.up();
  await expect
    .poll(async () => {
      const [above, below] = [await other.boundingBox(), await one.boundingBox()];
      return above && below && below.y > above.y && Math.abs(below.width - above.width) < 1;
    })
    .toBe(true);
  await page.keyboard.type("still");
  await expect.poll(first.received).toBe("still");
  expect(second.received()).toBe("");
});

test("a pane goes into another tab and into a new one, with its name and its program", async ({
  browser,
}) => {
  const programs = [startProgram(), startProgram(), startProgram()];
  const [first, second, third] = programs.map(({ address }) => address);
  const work = splitSpace("work", first!, second!);
  const named = work.tabs.map((each) => ({
    ...each,
    root: {
      ...each.root,
      children: each.root.children.map((node, index) =>
        index === 1 ? { ...node, title: "Build" } : node,
      ),
    },
  }));
  await writeSpaces(core.socketPath, [
    { ...work, tabs: [...named, ...space("more", third!).tabs] },
  ]);
  const page = await openSpace(browser);
  await expect(tabs(page)).toHaveCount(2);
  const [, target] = (await storedSpaces(core.socketPath))[0]!.tabs;

  await drag(page, title(page, "work-pane-1"), tab(page, target!.id));
  await page.mouse.up();
  await expect.poll(stored).toEqual([[first], [third, second]]);
  await expect(front(page)).toHaveAttribute("id", `layout-tab-${target!.id}`);
  await expect(panes(page)).toHaveCount(2);
  const moved = page.getByRole("heading", { name: "Build" }).filter({ visible: true });
  await expect(moved).toBeVisible();

  // Past the last tab, the strip makes a new one.
  const add = page.getByRole("button", { name: "New terminal in work" });
  await drag(page, moved, add);
  await expect(page.locator('[data-slot="tab-drop-line"]')).toBeVisible();
  await page.mouse.up();
  await expect.poll(stored).toEqual([[first], [third], [second]]);
  await expect(tabs(page)).toHaveCount(3);
  await expect(panes(page)).toHaveCount(1);
  await expect(moved).toBeVisible();
  expect(programs.map(({ running }) => running())).toEqual([true, true, true]);
});

test("a tab moves by its name, and a press that stays is a click", async ({ browser }) => {
  const programs = [startProgram(), startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [space("work", ...programs.map(({ address }) => address))]);
  const page = await openSpace(browser);
  await expect(tabs(page)).toHaveCount(3);
  const order = async () => (await storedSpaces(core.socketPath))[0]!.tabs.map(({ id }) => id);
  const [a, b, c] = await order();

  await drag(page, tab(page, a!).getByRole("tab"), tab(page, c!), [0.8, 0.5]);
  await expect(page.locator('[data-slot="tab-drop-line"]')).toBeVisible();
  await page.mouse.up();
  await expect.poll(order).toEqual([b, c, a]);
  await expect(front(page), "moving a tab does not bring another to the front").toHaveAttribute(
    "id",
    `layout-tab-${a}`,
  );

  await tab(page, b!).getByRole("tab").click();
  await expect(front(page)).toHaveAttribute("id", `layout-tab-${b}`);
  expect(await order()).toEqual([b, c, a]);
});

test("a drag ends when another device changes the tab, and the page says so", async ({
  browser,
}) => {
  const [first, second, third] = [startProgram(), startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [splitSpace("work", first.address, second.address)]);
  const page = await openSpace(browser);
  await drag(page, title(page, "work-pane-1"), pane(page, "work-pane-0"));
  await expect(dropZone(page)).toBeVisible();
  await writeSpaces(core.socketPath, [
    splitSpace("work", first.address, second.address, third.address),
  ]);
  await expect(page.getByRole("alert")).toHaveText(
    "The pane did not move, because its tab changed on the way. Try again.",
  );
  await expect(ghost(page)).toHaveCount(0);
  await page.mouse.up();
  expect(await stored()).toEqual([[first.address, second.address, third.address]]);
});
