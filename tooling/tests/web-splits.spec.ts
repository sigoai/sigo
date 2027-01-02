import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";

import { multiChunkPng } from "./clipboard-image-fixture.ts";
import { cleanUp, startCore } from "./core-fixture.ts";
import { recordDesignShot } from "./design-shot.ts";
import { startLinkedEnvironment, type LinkedEnvironment } from "./linked-environment.ts";
import {
  enterSpace,
  input,
  notice,
  observing,
  openComputerPage,
  panes,
  startLoggedProgram,
  terminal,
} from "./web-space-page.ts";
import { space, splitSpace, storedSpaces, writeSpaces } from "./web-spaces.ts";
import { screen } from "./web-terminal-page.ts";

// The splits of a tab in the browser (ADR-0098, SIGO-1280), on a real isolated core behind the local
// Relay. The rules for sizes are Desktop's and are tested in crates/sigo-layout-machine.

test.skip(!process.env.SIGO_TEST_HC, "Needs a real isolated herdr-core: set SIGO_TEST_HC.");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

let root: string;
let core: Awaited<ReturnType<typeof startCore>>;
let linked: LinkedEnvironment;
let pages: Page[] = [];

test.beforeAll(async ({ browser }) => {
  root = mkdtempSync("/tmp/hb-web-splits-");
  core = await startCore(join(root, "core"), "web-splits-probe");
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

/** Prints without a pause until it is stopped. */
const FLOOD = `
import os, time
line = 0
while True:
    os.write(1, "".join(f"flood {line + n:08d} " + "x" * 60 + "\\r\\n" for n in range(200)).encode())
    line += 200
    time.sleep(0.01)
`;
/** Shows every byte that it reads. */
const ECHO = `
import os, tty
tty.setraw(0)
os.write(1, b"ECHO ")
while True:
    data = os.read(0, 65536)
    if not data: break
    os.write(1, data)
`;

const startProgram = () => startLoggedProgram(core, root);
const pane = (page: Page, id: string) => page.locator(`[data-pane-id="${id}"]`);
const divider = (page: Page) => page.getByRole("separator", { name: "Pane width" });
const storedRoot = async () => (await storedSpaces(core.socketPath))[0]?.tabs[0]?.root;
const width = async (box: Locator) => (await box.boundingBox())?.width ?? 0;

async function openSpace(browser: Browser, name = "work"): Promise<Page> {
  const page = await openComputerPage(browser, linked);
  pages.push(page);
  await enterSpace(page, name);
  return page;
}

async function takeControl(box: Locator) {
  await expect(observing(box)).toBeVisible({ timeout: 20_000 });
  await terminal(box).click();
  await expect(observing(box)).toHaveCount(0);
}

test("the pane menu inserts one chosen image path without pressing Enter", async ({ browser }) => {
  const program = startProgram();
  await writeSpaces(core.socketPath, [space("work", program.address)]);
  const page = await openSpace(browser);
  await expect(observing(page)).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Pane menu" }).click();
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Insert image…" }).click();
  const picker = await choosing;
  expect(picker.isMultiple()).toBe(false);
  await picker.setFiles({ name: "image.png", mimeType: "image/png", buffer: multiChunkPng() });
  await expect.poll(program.received).toMatch(/^'[^']+'$/);
  await expect(input(page)).toBeFocused();
});

test("a split opens a shell beside the pane, and only the focused one gets the keys", async ({
  browser,
}) => {
  const program = startProgram();
  await writeSpaces(core.socketPath, [space("work", program.address)]);
  const page = await openSpace(browser);
  const first = pane(page, "work-tab-pane");
  await takeControl(first);
  await page.keyboard.type("one");
  await expect.poll(program.received).toBe("one");

  await first.locator('[data-slot="pane-title"]').click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText([
    "Rename",
    "Split right",
    "Split down",
    "Insert image…",
    `Copy terminal ID (${program.address})`,
    "More",
    "Close",
  ]);
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "Rename" }).fill("Release");
  await page.keyboard.press("Enter");
  await expect(first.locator('[data-slot="pane-title"]')).toHaveText("Release");
  await first.getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "Split right" }).click();
  await expect(panes(page)).toHaveCount(2);
  const second = page.locator('[data-slot="pane"][data-focused="true"]');
  await expect(second).not.toHaveAttribute("data-pane-id", "work-tab-pane");
  await expect(input(second)).toBeFocused();
  await expect(observing(second)).toHaveCount(0);
  await page.keyboard.type("lost to the first");
  await terminal(first).click();
  await expect(first).toHaveAttribute("data-focused", "true");
  await page.keyboard.type("!");
  await expect.poll(program.received).toBe("one!");
  expect((await storedRoot())?.type).toBe("row");

  // Closing the new pane gives its room back, and undo brings it where it was.
  await terminal(page.locator('[data-slot="pane"][data-focused="false"]')).click();
  await page.locator('[data-focused="true"]').getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "Close" }).click();
  await expect(panes(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Undo close" }).click();
  await expect(panes(page)).toHaveCount(2);
  await expect(notice(page)).toHaveCount(0);
});

test("a divider moves with the pointer, and the program gets one new size at the end", async ({
  browser,
}) => {
  const [first, second] = [startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [splitSpace("work", first.address, second.address)]);
  const page = await openSpace(browser);
  const [left, right] = [pane(page, "work-pane-0"), pane(page, "work-pane-1")];
  await takeControl(left);
  // The size of the pane arrives after control does.
  await expect.poll(() => first.sizes().length).toBeGreaterThan(1);
  await page.waitForTimeout(500);
  const [before, observed] = [first.sizes(), second.sizes()];

  const bar = (await divider(page).boundingBox())!;
  // The cards are 4px apart, and the divider can be grabbed 2px over each of them (decision 0276).
  expect(bar.width).toBe(4);
  for (const x of [bar.x - 1, bar.x + bar.width + 1])
    expect(
      await page.evaluate(
        ([left = 0, top = 0]) =>
          document.elementFromPoint(left, top)?.closest("[data-slot=split-divider]") !== null,
        [x, bar.y + 200],
      ),
    ).toBe(true);
  await page.screenshot({ path: test.info().outputPath("split.png") });
  const start = await width(left);
  await page.mouse.move(bar.x + bar.width / 2, bar.y + 200);
  await page.mouse.down();
  // Where the divider is and the edge of the pane before it, read in the frames of the drag.
  await page.evaluate(() => {
    const gaps: number[] = [];
    Object.assign(window, { dividerGaps: gaps });
    const read = () => {
      const divider = document.querySelector("[data-slot=split-divider]");
      const pane = document.querySelector("[data-pane-id=work-pane-0]");
      if (divider && pane)
        gaps.push(divider.getBoundingClientRect().left - pane.getBoundingClientRect().right);
      requestAnimationFrame(read);
    };
    read();
  });
  for (let step = 1; step <= 20; step += 1)
    await page.mouse.move(bar.x + bar.width / 2 - step * 10, bar.y + 200);
  await expect.poll(async () => Math.round(start - (await width(left)))).toBe(200);
  await page.waitForTimeout(300);
  expect(first.sizes(), "no size on the way").toEqual(before);
  const gaps = await page.evaluate(
    () => (window as unknown as { dividerGaps: number[] }).dividerGaps,
  );
  expect(gaps.length).toBeGreaterThan(10);
  expect(Math.max(...gaps.map(Math.abs)), "the divider stays between the panes").toBeLessThan(2);
  await page.mouse.up();

  await expect.poll(() => first.sizes().length).toBe(before.length + 1);
  const columns = (sizes: string[]) => Number.parseInt(sizes.at(-1) ?? "", 10);
  expect(columns(first.sizes())).toBeLessThan(columns(before));
  expect(second.sizes(), "nobody types in the other one, so it keeps its size").toEqual(observed);
  await expect
    .poll(async () => (await storedRoot())?.children?.map(({ size }) => size?.weight ?? 1))
    .toEqual([expect.closeTo(0.6, 1), expect.closeTo(1.4, 1)]);
  expect(Math.round(start - (await width(left)))).toBe(200);
  await expect(input(left), "the terminal kept the keyboard").toBeFocused();

  // Keys move it too, each press from where it is shown.
  const now = await width(right);
  await divider(page).focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await expect.poll(async () => Math.round((await width(right)) - now)).toBeGreaterThan(90);
});

test("a narrow window shows the focused pane, and the splits come back with the room", async ({
  browser,
}) => {
  const [first, second] = [startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [splitSpace("work", first.address, second.address)]);
  const saved = await storedRoot();
  const page = await openSpace(browser);
  await takeControl(pane(page, "work-pane-1"));
  await expect(panes(page)).toHaveCount(2);

  await page.setViewportSize({ width: 1000, height: 700 });
  await expect(panes(page)).toHaveCount(1);
  await expect(pane(page, "work-pane-1")).toBeVisible();
  await expect(divider(page)).toHaveCount(0);
  await page.keyboard.type("b");
  await expect.poll(second.received).toBe("b");
  await pane(page, "work-pane-1").getByRole("button", { name: "Pane menu" }).click();
  await page.getByRole("menuitem", { name: "Show Python" }).click();
  await expect(pane(page, "work-pane-0")).toBeVisible();
  await pane(page, "work-pane-0").getByRole("button", { name: "Python" }).click({ timeout: 5_000 });
  await expect(pane(page, "work-pane-1")).toBeVisible();
  // The other pane waits by name.
  await pane(page, "work-pane-1").getByRole("button", { name: "Python" }).click();
  await expect(pane(page, "work-pane-0")).toBeVisible();
  await expect(pane(page, "work-pane-1")).toBeHidden();
  await page.keyboard.type("lost");
  expect(second.received(), "a hidden pane gets nothing").toBe("b");

  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(panes(page)).toHaveCount(2);
  expect(await storedRoot()).toEqual(saved);
});

test("two pages edit the same splits, and what they show stays valid", async ({ browser }) => {
  const programs = [startProgram(), startProgram(), startProgram()];
  await writeSpaces(core.socketPath, [
    splitSpace("work", ...programs.map(({ address }) => address)),
  ]);
  const [one, other] = [await openSpace(browser), await openSpace(browser)];
  await expect(panes(one)).toHaveCount(3);
  await expect(panes(other)).toHaveCount(3);

  // One moves a divider while the other closes a pane of the same split.
  const bar = (await divider(one).first().boundingBox())!;
  await one.mouse.move(bar.x + bar.width / 2, bar.y + 200);
  await one.mouse.down();
  await one.mouse.move(bar.x - 60, bar.y + 200, { steps: 5 });
  await terminal(pane(other, "work-pane-2")).click();
  await pane(other, "work-pane-2").getByRole("button", { name: "Pane menu" }).click();
  await other.getByRole("menuitem", { name: "Close" }).click();
  await expect(panes(other)).toHaveCount(2);
  await expect(panes(one)).toHaveCount(2);
  await one.mouse.up();

  const drawn = async (page: Page) =>
    Promise.all(["work-pane-0", "work-pane-1"].map((id) => width(pane(page, id))));
  await expect
    .poll(async () => {
      const [mine, theirs] = [await drawn(one), await drawn(other)];
      return mine.every((size, index) => Math.abs(size - (theirs[index] ?? 0)) < 1);
    })
    .toBe(true);
  expect((await storedRoot())?.children?.map(({ id }) => id)).toEqual([
    "work-pane-0",
    "work-pane-1",
  ]);
  const [mine] = await drawn(one);
  expect(mine).toBeGreaterThan(90);
});

/** How long 40 keys take from the press to the screen of the pane that has the focus. */
async function typingCosts(box: Locator) {
  const costs: number[] = [];
  for (let count = 1; count <= 40; count += 1) {
    const typed = "abcdefghij"[count % 10]!;
    costs.push(
      await box.locator("canvas").evaluate(async (canvas, key) => {
        const hook = Reflect.get(window, "sigoTerminalScreen") as {
          screenText(canvas: Element): Promise<string | undefined>;
        };
        const length = async () => (await hook.screenText(canvas))?.replace(/\s/g, "").length ?? 0;
        const from = await length();
        const start = performance.now();
        const init = { key, code: `Key${key.toUpperCase()}`, bubbles: true, cancelable: true };
        const field = document.activeElement as HTMLTextAreaElement;
        field.dispatchEvent(new KeyboardEvent("keydown", init));
        field.value = key;
        field.dispatchEvent(
          new InputEvent("input", { data: key, inputType: "insertText", bubbles: true }),
        );
        field.dispatchEvent(new KeyboardEvent("keyup", init));
        while ((await length()) <= from && performance.now() - start < 5_000)
          await new Promise(requestAnimationFrame);
        return performance.now() - start;
      }, typed),
    );
  }
  costs.sort((a, b) => a - b);
  return { median: costs[20]!, p95: costs[37]!, longest: costs.at(-1)! };
}

test("typing stays quick while every other pane prints", async ({ browser }) => {
  if (!core.runChild) throw new Error("The real core starts terminals.");
  const run = (name: string, code: string) => core.runChild!(null, name, ["python3", "-c", code]);
  const echo = run("echo", ECHO);
  const floods = ["flood-1", "flood-2", "flood-3"].map((name) => run(name, FLOOD));
  await writeSpaces(core.socketPath, [splitSpace("work", echo, ...floods)]);
  const page = await openSpace(browser);
  const first = pane(page, "work-pane-0");
  await expect(panes(page)).toHaveCount(4);
  await takeControl(first);
  const shown = (id: string) => screen(pane(page, id));
  await expect.poll(() => shown("work-pane-0")).toContain("ECHO");
  for (const id of ["work-pane-1", "work-pane-2", "work-pane-3"])
    await expect.poll(() => shown(id)).toContain("flood");

  const before = await shown("work-pane-3");
  const beside = await typingCosts(first);
  expect(await shown("work-pane-3"), "the others went on").not.toBe(before);
  // The same program alone, for comparison.
  await writeSpaces(core.socketPath, [space("work", echo)]);
  const only = pane(page, "work-tab-pane");
  await expect(panes(page)).toHaveCount(1);
  await takeControl(only);
  const alone = await typingCosts(only);
  const result = JSON.stringify({ beside, alone });
  test.info().annotations.push({ type: "typing", description: result });
  console.log("typing", result);
  // A guard against a hang on a shared machine. The numbers above are the measure.
  expect(beside.p95).toBeLessThan(500);
});

test("leaving a terminal with the keyboard says how to get back, three times", async ({
  browser,
}) => {
  const program = startProgram();
  await writeSpaces(core.socketPath, [space("work", program.address)]);
  const page = await openSpace(browser);
  const only = pane(page, "work-tab-pane");
  await takeControl(only);
  const said = page.getByText("You left the terminal. Press Return to type in it again.");
  for (let time = 1; time <= 4; time += 1) {
    await expect(said).toHaveCount(0);
    await page.keyboard.press("Shift+Escape");
    await expect(terminal(only)).toBeFocused();
    await expect(said).toHaveCount(time <= 3 ? 1 : 0);
    if (time === 1)
      await recordDesignShot(page, {
        board: "TerminalKeyboardAccess",
        state: { state: "output" },
        theme: "light",
      });
    await page.keyboard.press("Enter");
    await expect(input(only)).toBeFocused();
  }
  await page.keyboard.type("back");
  await expect.poll(program.received).toBe("back");
});
