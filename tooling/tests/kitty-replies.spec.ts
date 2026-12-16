import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Page } from "@playwright/test";

import { captureScreen, evidenceDir, startCore } from "./core-fixture.ts";
import {
  kitten,
  kittyProbe as probe,
  magentaArea as magenta,
  magentaPng,
} from "./kitty-fixture.ts";
import { startLocalEnvironment, type LocalEnvironment } from "./local-environment.ts";

// SIGO-353 (ADR-0017 SIGO-193 section, ADR-0028): kitty query answers from the local VT and the holder's cell pixels reach a real
// isolated core only while this client holds the terminal. The probe asks what `kitten icat` asks first (kitty support query and
// CSI 14 t window pixels) and counts the answers the program actually receives, so a lost answer shows as 0 and a duplicate as 2.
// With kitty installed, real `kitten icat` detects support through those answers and draws an image that follows its text.
// The holder's default colors reach core the same way (FACTS), so core answers OSC 11 with what the pane draws.

test.setTimeout(240_000);

const hc = process.env.SIGO_TEST_HC;
const colorProbe = fileURLToPath(new URL("./color-probe.py", import.meta.url));

/** Lines on screen that are a probe result, in order. */
async function results(screen: () => Promise<string>) {
  return (await screen())
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("kitty-answers="));
}

async function setUp(name: string) {
  const root = mkdtempSync("/tmp/hb-kitty-replies-");
  const coreRoot = join(root, "core");
  const core = await startCore(coreRoot, name);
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
  run(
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
  const local = await startLocalEnvironment({ root, coreSocket: core.socketPath });
  return {
    root: coreRoot,
    local,
    async dispose() {
      try {
        await local.dispose();
      } finally {
        try {
          await core.stop();
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      }
    },
  };
}

/** Open the shell on `page`, recording painted text. */
async function openShell(page: Page, local: LocalEnvironment) {
  const screen = await captureScreen(page);
  await page.goto(local.href);
  await page.getByRole("link", { name: "kitty-shell" }).click();
  await expect.poll(screen).toContain("$");
  return screen;
}

/** Type a command into the terminal on `page` (the first key takes control, ADR-0016) and press Enter. */
async function type(page: Page, command: string) {
  await page.getByRole("region", { name: "Terminal screen" }).first().click();
  await page.keyboard.type(command);
  await page.keyboard.press("Enter");
}

test("a held terminal answers kitty queries exactly once with window pixels from its cell size; observers answer nothing, also across a takeover handoff", async ({
  page,
}) => {
  test.skip(!hc, "needs SIGO_TEST_HC: answers must reach a real PTY through core");
  const scene = await setUp("kitty-replies");
  try {
    await scene.local.signIn(page);
    const first = await openShell(page, scene.local);
    const command = `python3 -u ${probe} 1.5`;

    // Holder alone: one answer, and core reports the window in pixels from the cell size this client sent.
    await type(page, command);
    await expect.poll(() => results(first)).toHaveLength(1);
    const [held] = await results(first);
    expect(held).toMatch(/^kitty-answers=1 window=\d+x\d+$/);
    const [, width, height] = /window=(\d+)x(\d+)/.exec(held ?? "") ?? [];
    expect(Number(width)).toBeGreaterThan(0);
    expect(Number(height)).toBeGreaterThan(0);

    // A second viewer opens the same terminal and only observes: the holder's query still gets exactly one answer.
    const second = await page.context().newPage();
    const secondScreen = await openShell(second, scene.local);
    await page.bringToFront();
    await type(page, command);
    await expect.poll(() => results(first)).toHaveLength(2);

    // Handoff: the second viewer takes over by typing; the first now observes. Still exactly one answer per query.
    await second.bringToFront();
    await type(second, command);
    await expect.poll(() => results(secondScreen), { timeout: 15_000 }).toHaveLength(3);
    expect(await results(secondScreen)).toEqual([
      expect.stringMatching(/^kitty-answers=1 /),
      expect.stringMatching(/^kitty-answers=1 /),
      expect.stringMatching(/^kitty-answers=1 window=[1-9]\d*x[1-9]\d*$/),
    ]);
    await second.screenshot({ path: join(evidenceDir("SIGO-353"), "kitty-probe-handoff.png") });
    await second.close();
  } finally {
    await scene.dispose();
  }
});

test("core answers OSC 11 with the holder's focused card surface and tells a mode-2031 program when the theme switches", async ({
  page,
}) => {
  test.skip(!hc, "needs SIGO_TEST_HC: color answers come from a real core");
  const scene = await setUp("color-replies");
  try {
    // Follow-system theme: the emulated scheme switches it.
    await page.emulateMedia({ colorScheme: "dark" });
    await scene.local.signIn(page);
    const screen = await openShell(page, scene.local);
    await type(page, `python3 -u ${colorProbe} 20`);
    // Dark `--surface-pane` (#1D1D23), as Codex reads it before drawing its message blocks.
    await expect.poll(screen).toContain("color-bg=rgb:1d1d/1d1d/2323");
    await page.emulateMedia({ colorScheme: "light" });
    // Light `--surface-pane` (#FFFFFF) after core's 997 push (decision 0138).
    await expect
      .poll(screen, { timeout: 15_000 })
      .toMatch(/color-push=2\s+color-bg=rgb:ffff\/ffff\/ffff/);
  } finally {
    await scene.dispose();
  }
});

test("real kitten icat: detects support through the held terminal's kitty answers and draws an image that moves with its text", async ({
  page,
}) => {
  test.skip(!hc, "needs SIGO_TEST_HC: icat must run in a real PTY");
  test.skip(!kitten, "needs kitty's kitten (PATH, SIGO_TEST_KITTEN, or /Applications/kitty.app)");
  const scene = await setUp("kitty-icat");
  try {
    const image = join(scene.root, "magenta.png");
    writeFileSync(image, magentaPng(96));
    await scene.local.signIn(page);
    const screen = await openShell(page, scene.local);

    // icat reads the window pixel size only from the PTY (TIOCGWINSZ). herdr-core answers CSI 14 t from the holder's cell FACTS but
    // does not write those pixels into the PTY winsize yet, so hand icat the size core reports (`--use-window-size`); with a core that
    // fills the winsize, plain `icat --print-window-size` reports it too.
    await type(page, `python3 -u ${probe} 1; stty size`);
    await expect.poll(() => results(screen)).toHaveLength(1);
    await expect.poll(screen).toMatch(/kitty-answers=1 window=\d+x\d+\s*\n\s*\d+ \d+/);
    const reported = /window=(\d+)x(\d+)\s*\n\s*(\d+) (\d+)/.exec(await screen());
    const [, width, height, rows, cols] = reported ?? [];
    expect(Number(width)).toBeGreaterThan(0);
    expect(Number(height)).toBeGreaterThan(0);
    const size = `--use-window-size ${cols},${rows},${width},${height}`;

    await type(page, `${kitten} icat --print-window-size; echo printed=$?`);
    await expect.poll(screen, { timeout: 15_000 }).toMatch(/printed=\d/);
    const ptyPixels = /(\d+)x(\d+)\s*\n\s*printed=0/.exec(await screen());
    test.info().annotations.push({
      type: "pty-pixels",
      description: `icat --print-window-size reported ${ptyPixels?.[0].split(/\s/)[0] ?? "nothing"}; core-reported window ${width}x${height}`,
    });

    await type(page, `${kitten} icat ${size} --detect-support; echo detect=$?`);
    await expect.poll(screen, { timeout: 15_000 }).toMatch(/detect=\d/);
    expect(await screen()).toContain("detect=0");

    // Fill the screen first so later output scrolls it.
    await type(page, "seq 1 80");
    await expect.poll(screen).toContain("80");
    await type(page, `${kitten} icat ${size} --align left ${image}; echo AFTER`);
    await expect.poll(screen, { timeout: 15_000 }).toContain("AFTER");
    await expect.poll(() => magenta(page)).toBeDefined();
    const drawn = await magenta(page);
    if (!drawn) throw new Error("image not painted");

    // Output scrolls the screen by four rows (three lines and the next prompt): the image moves up with its text, same size.
    await type(page, "seq 1 3");
    await expect.poll(async () => (await magenta(page))?.top ?? Infinity).toBeLessThan(drawn.top);
    const moved = await magenta(page);
    expect(moved?.height).toBe(drawn.height);
    await page.screenshot({ path: join(evidenceDir("SIGO-353"), "kitten-icat.png") });
  } finally {
    await scene.dispose();
  }
});
