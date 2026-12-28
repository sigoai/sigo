import { expect, test, type Page } from "@playwright/test";

import { magentaArea, placeholderPreview } from "./kitty-fixture.ts";
import { rows, skipWithoutWebGpu, takeControl, viewport } from "./web-terminal-page.ts";
import { MAC_CHROME, useWebTerminals } from "./web-terminal-program.ts";

// Images that a program shows with the Kitty graphics protocol (ADR-0028, SIGO-1279): a real isolated
// core and the page's own renderer, with both GPU APIs.

const terminals = useWebTerminals("web-kitty");
test.describe.configure({ mode: "default" });
test.setTimeout(90_000);

const ROWS = 4;
/** One magenta pixel, stretched over 8 columns and 4 rows. */
const pixel = Buffer.from([255, 0, 255, 255]).toString("base64");
const show = `\x1b_Ga=T,i=9,f=32,s=1,v=1,c=8,r=${ROWS},q=2;${pixel}\x1b\\`;
const lines = (count: number) =>
  Array.from({ length: count }, (_, at) => `line ${at}\r\n`).join("");

const anchorRow = async (page: Page) => (await rows(page)).findIndex((row) => row === "ANCHOR");

for (const backend of ["webgpu", "webgl2"] as const)
  test(`an image shows, moves with its lines, scrolls and goes with ${backend}`, async ({
    browser,
  }) => {
    const program = terminals.startProgram();
    const page = await terminals.openPage(
      browser,
      program.address,
      MAC_CHROME,
      undefined,
      async (opened) => {
        if (backend === "webgl2")
          await opened.addInitScript(() => Reflect.deleteProperty(Navigator.prototype, "gpu"));
      },
    );
    await takeControl(page);
    program.print(`\r\n${lines(80)}ANCHOR\r\n${show}\r\nAFTER\r\n`);
    await expect.poll(() => magentaArea(page)).toBeDefined();
    await expect.poll(() => anchorRow(page)).toBeGreaterThan(0);
    const drawnWith = await viewport(page)
      .locator("canvas")
      .evaluate((element) =>
        (element as HTMLCanvasElement).getContext("webgl2") ? "webgl2" : "webgpu",
      );
    skipWithoutWebGpu(drawnWith !== backend);

    const first = await magentaArea(page);
    if (!first) throw new Error("The image is not drawn.");
    const cell = first.height / ROWS;
    expect(cell).toBeGreaterThan(8);
    /** The image starts one row under its ANCHOR line. */
    const top = (await viewport(page).locator("canvas").boundingBox())?.y ?? 0;
    const attached = async () => {
      const [area, row] = [await magentaArea(page), await anchorRow(page)];
      return area ? Math.abs(area.top - (top + (row + 1) * cell)) : Infinity;
    };
    await expect.poll(attached).toBeLessThan(cell / 2);

    // Output moves it up with its line.
    const before = await anchorRow(page);
    program.print(lines(3));
    await expect.poll(() => anchorRow(page)).toBe(before - 3);
    await expect.poll(attached).toBeLessThan(cell / 2);

    // Scrolling back moves it down, and far away it is not drawn.
    await viewport(page).hover();
    await page.mouse.wheel(0, -2 * cell);
    await expect.poll(() => anchorRow(page)).toBeGreaterThan(before - 3);
    await expect.poll(attached).toBeLessThan(cell / 2);
    await viewport(page).evaluate((element) => element.scrollTo({ top: 0 }));
    await expect.poll(() => magentaArea(page)).toBeUndefined();
    await page.getByRole("button", { name: "Back to latest" }).click();
    await expect.poll(() => magentaArea(page)).toBeDefined();

    // Deleting the image leaves its lines.
    program.print("\x1b_Ga=d,d=I,i=9\x1b\\");
    await expect.poll(() => magentaArea(page)).toBeUndefined();
    expect(await anchorRow(page)).toBe(before - 3);
  });

test("a preview placed with Unicode placeholders shows as one image, not as text", async ({
  browser,
}) => {
  const program = terminals.startProgram();
  const page = await terminals.openPage(browser, program.address);
  await takeControl(page);
  program.print(`\r\nANCHOR\r\n${placeholderPreview(7, 8, 4)}AFTER\r\n`);
  await expect.poll(() => magentaArea(page)).toBeDefined();
  await expect.poll(() => rows(page)).toContain("AFTER");

  const text = await rows(page);
  const anchor = text.indexOf("ANCHOR");
  expect(text.slice(anchor, anchor + 6)).toEqual(["ANCHOR", "", "", "", "", "AFTER"]);
  // Four rows are taller than eight columns are wide, so the square image is centered between its lines.
  const area = await magentaArea(page);
  const canvas = await viewport(page).locator("canvas").boundingBox();
  if (!area || !canvas) throw new Error("The preview is not drawn.");
  const cell = canvas.height / text.length;
  expect(area.height).toBeGreaterThan(2 * cell);
  expect(area.height).toBeLessThan(4 * cell);
  const center = canvas.y + (anchor + 3) * cell;
  expect(Math.abs(area.top + area.height / 2 - center)).toBeLessThan(2);

  // Printing over the cells takes the image away.
  program.print("\x1b[2J\x1b[HGONE\r\n");
  await expect.poll(() => magentaArea(page)).toBeUndefined();
});

test("only a page in control answers a question about images, and once", async ({ browser }) => {
  const program = terminals.startProgram();
  const question = "\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\";
  const watching = await terminals.openPage(browser, program.address);
  const page = await terminals.openPage(browser, program.address);
  program.print(question);
  await page.waitForTimeout(1_000);
  await program.expectNew("");

  await takeControl(page);
  await page.keyboard.type("a");
  await program.expectNew("a");
  program.print(question);
  await program.expectNew("\x1b_Gi=31;OK\x1b\\");
  await page.waitForTimeout(1_000);
  await program.expectNew("");
  await expect(watching.getByRole("status").filter({ hasText: "Observing" })).toBeVisible();
});
