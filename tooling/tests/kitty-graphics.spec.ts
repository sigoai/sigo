import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { terminalRerunReceiptSchema } from "#test-fixtures/terminals-contract";

import { captureScreen, evidenceDir, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";
import { decodePng } from "./png-pixels.ts";

// SIGO-304 (ADR-0028): a kitty graphics image written into a real isolated-core PTY draws on the local presentation path
// (local VT stores and places it, the single canvas paints it) and stays attached to its text when output scrolls the
// screen and when the viewport scrolls back. The shell prints the APC bytes with printf; real `kitten icat` with its
// queries and answers is covered by kitty-replies.spec.ts (SIGO-353).

test.setTimeout(180_000);

const hc = process.env.SIGO_TEST_HC;

/** 1x1 opaque magenta RGBA (f=32), stretched over 8 columns x 4 rows. */
const MAGENTA = Buffer.from([255, 0, 255, 255]).toString("base64");
const ROWS = 4;
const APC = String.raw`\033_Ga=T,f=32,s=1,v=1,c=8,r=${ROWS},q=2;${MAGENTA}\033\\`;

type Box = { top: number; left: number; width: number; height: number };
type Shot = ReturnType<typeof decodePng>;

const isMagenta = ([r, g, b]: readonly [number, number, number]) => r > 230 && g < 30 && b > 230;
const isInk = ([r, g, b]: readonly [number, number, number]) => r + g + b < 300;

/** Bounding box of magenta pixels, or undefined when none are painted. */
function magentaBox(shot: Shot): Box | undefined {
  let [top, left, bottom, right] = [Infinity, Infinity, -1, -1];
  for (let y = 0; y < shot.height; y++) {
    for (let x = 0; x < shot.width; x++) {
      if (!isMagenta(shot.at(x, y))) continue;
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  }
  return bottom < 0 ? undefined : { top, left, width: right - left + 1, height: bottom - top + 1 };
}

/** Pixel rows between the image edge and the nearest text ink straight above or below it (within the image columns). */
function inkGap(shot: Shot, box: Box, step: -1 | 1): number {
  const start = step < 0 ? box.top - 1 : box.top + box.height;
  for (let y = start, gap = 0; y >= 0 && y < shot.height; y += step, gap++) {
    for (let x = box.left; x < box.left + box.width; x++) if (isInk(shot.at(x, y))) return gap;
  }
  return Infinity;
}

/** Where the image is and how tightly it sits between the ANCHOR line above and the AFTER line below. */
async function inspect(page: Page) {
  const shot = decodePng(await page.screenshot());
  const box = magentaBox(shot);
  return box && { box, above: inkGap(shot, box, -1), below: inkGap(shot, box, 1) };
}

test("kitty image printed in a real PTY draws on the canvas and moves with its text on output and viewport scroll", async ({
  page,
}) => {
  test.skip(!hc, "needs SIGO_TEST_HC: the APC bytes must come from a real PTY");
  const root = mkdtempSync("/tmp/hb-kitty-");
  const coreRoot = join(root, "core");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let local: LocalEnvironment | undefined;
  try {
    core = await startCore(coreRoot, "kitty-probe");
    const env = {
      PATH: process.env.PATH,
      HOME: coreRoot,
      HC_SESSION: basename(coreRoot),
      HC_SOCKET: core.socketPath,
      XDG_RUNTIME_DIR: coreRoot,
      XDG_CONFIG_HOME: coreRoot,
      XDG_STATE_HOME: coreRoot,
      XDG_DATA_HOME: coreRoot,
      XDG_CACHE_HOME: coreRoot,
    };
    const run = (...args: string[]) =>
      execFileSync(hc ?? "hc", args, { env, cwd: coreRoot, encoding: "utf8", timeout: 10_000 });
    const shell = run(
      "run",
      "--bg",
      "--no-parent",
      "--no-notify",
      "--name",
      "kitty-shell",
      "env",
      "PS1=$ ",
      "/bin/sh",
    );
    await seedSinglePaneSpace(
      core.socketPath,
      terminalRerunReceiptSchema.parse(JSON.parse(shell)).terminalId,
    );
    local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
    const screen = await captureScreen(page);
    await local.signIn(page);
    await page.goto(local.href);
    await page.getByRole("link", { name: "kitty-shell" }).click();
    await expect.poll(screen).toContain("$");

    /** Viewport row of the line that is exactly `ANCHOR` (the echoed command line spells it `ANC""HOR`). */
    const anchorRow = async () =>
      (await screen()).split("\n").findIndex((line) => line.trim() === "ANCHOR");

    // History first so the viewport can scroll back, then the image right under the anchor line, then a few lines.
    run("send", "kitty-shell", "seq 1 80");
    await expect.poll(screen).toContain("80");
    run("send", "kitty-shell", `echo ANC""HOR; printf '${APC}'; echo; echo AFTER`);
    await expect.poll(screen).toContain("AFTER");
    await expect.poll(() => inspect(page)).toBeDefined();
    const first = await inspect(page);
    if (!first) throw new Error("image not painted");
    // c=8, r=4 spans whole cells: the box is 4 rows tall, so one row is a quarter of it.
    const cell = first.box.height / ROWS;
    expect(cell).toBeGreaterThan(8);
    expect(first.box.width / 8).toBeGreaterThan(4);
    /** The image fills the rows right under ANCHOR and right above AFTER: text ink within half a cell on both sides. */
    const attached = (seen: Awaited<ReturnType<typeof inspect>>) =>
      seen !== undefined && seen.above < cell / 2 && seen.below < cell / 2;
    expect(attached(first)).toBe(true);
    const firstAnchor = await anchorRow();
    expect(firstAnchor).toBeGreaterThanOrEqual(0);

    // Output scrolls the screen up: three lines plus the next prompt move the anchor up by 4 rows, and the image moves with it.
    run("send", "kitty-shell", "seq 1 3");
    await expect.poll(anchorRow).toBe(firstAnchor - 4);
    await expect
      .poll(async () => (await inspect(page))?.box.top)
      .toBeCloseTo(first.box.top - 4 * cell, -0.5);
    expect(attached(await inspect(page))).toBe(true);

    // Scroll the viewport back in small wheel steps (the image stays on screen): the image moves down and stays between its lines.
    const live = await inspect(page);
    const viewport = page.locator(".terminal-viewport").first();
    const area = await viewport.boundingBox();
    if (!area || !live) throw new Error("terminal viewport has no box");
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
    const scrolledFrom = await anchorRow();
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, -20);
        return anchorRow();
      })
      .toBeGreaterThan(scrolledFrom);
    await expect
      .poll(async () => {
        const seen = await inspect(page);
        return attached(seen) && seen !== undefined && seen.box.top >= live.box.top + cell;
      })
      .toBe(true);
    const scrolled = await inspect(page);
    expect(scrolled?.box.left).toBe(first.box.left);
    expect(scrolled?.box.height).toBe(first.box.height);
    await page.screenshot({ path: join(evidenceDir("SIGO-304"), "kitty-scrolled-back.png") });
  } finally {
    await local?.dispose();
    try {
      await core?.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});
