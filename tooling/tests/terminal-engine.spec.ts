import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { decodePng } from "./png-pixels.ts";

// The Web terminal engine (ADR-0098) in a real browser: Ghostty's parser and the Rust renderer draw
// fixed content on a test page, with no computer. Exact background pixels and glyph ink are checked
// everywhere; whole screenshots only on a maintainer's Mac, because CJK glyphs come from system fonts.
const root = "apps/web/node_modules/.cache/sigo-terminal-engine";
const types: Readonly<Record<string, string>> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
};
const compareScreenshots = process.platform === "darwin" && !process.env.CI;

let server: Server;
let origin: string;

test.use({ viewport: { width: 640, height: 320 }, deviceScaleFactor: 1 });

test.beforeAll(async () => {
  if (!existsSync("packages/terminal-engine/wasm/sigo_web_bindings_bg.wasm"))
    throw new Error("The engine is not built: run pnpm build:wasm.");
  execFileSync(
    "pnpm",
    [
      "--filter",
      "@sigo/web",
      "exec",
      "vite",
      "build",
      "--config",
      "vite.terminal-engine.config.ts",
      "--logLevel",
      "warn",
    ],
    { stdio: "inherit" },
  );
  server = createServer((request, response) => {
    const path = normalize(new URL(request.url ?? "/", "http://localhost").pathname);
    readFile(join(root, path)).then(
      (body) => {
        response.writeHead(200, {
          "Content-Type": types[extname(path)] ?? "application/octet-stream",
          // The production policy for scripts (apps/web/public/_headers).
          "Content-Security-Policy": "script-src 'self' 'wasm-unsafe-eval'",
        });
        response.end(body);
      },
      () => response.writeHead(404).end(),
    );
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(() => {
  server?.close();
});

async function hasWebGpu(page: Page) {
  await page.goto(`${origin}/terminal-engine.html`);
  return page.evaluate(async () => {
    const { gpu } = navigator as unknown as {
      gpu?: { requestAdapter: () => Promise<unknown> };
    };
    return Boolean(await gpu?.requestAdapter());
  });
}

async function openTerminal(page: Page, backend: string) {
  await page.goto(`${origin}/terminal-engine.html?backend=${backend}`);
  await page.getByRole("button", { name: "Open terminal" }).click();
  await expect(page.getByRole("status")).toHaveText(`Drawn with ${backend}`);
  const canvas = page.locator("canvas");
  const [cellWidth = 0, cellHeight = 0] = ((await canvas.getAttribute("data-cell")) ?? "")
    .split("x")
    .map(Number);
  const image = decodePng(await canvas.screenshot());
  return {
    canvas,
    /** Color in the middle of a cell. */
    center: (col: number, row: number) =>
      image.at(Math.floor((col + 0.5) * cellWidth), Math.floor((row + 0.5) * cellHeight)),
    /** Every pixel strictly inside the cells `from..to` of a row. */
    pixels(from: number, to: number, row: number) {
      const found: (readonly [number, number, number])[] = [];
      for (let y = Math.ceil(row * cellHeight); y < Math.floor((row + 1) * cellHeight); y += 1)
        for (let x = Math.ceil(from * cellWidth); x < Math.floor(to * cellWidth); x += 1)
          found.push(image.at(x, y));
      return found;
    },
  };
}

for (const backend of ["webgpu", "webgl2"]) {
  test(`draws colors and wide characters with ${backend}`, async ({ page }) => {
    if (backend === "webgpu")
      test.skip(!(await hasWebGpu(page)), "This browser has no WebGPU adapter.");
    const { canvas, center, pixels } = await openTerminal(page, backend);

    // True-color backgrounds arrive exactly, with an exact cell edge.
    expect(center(0, 1)).toEqual([200, 30, 60]);
    expect(center(3, 1)).toEqual([200, 30, 60]);
    expect(center(4, 1)).toEqual([30, 160, 90]);
    expect(center(7, 1)).toEqual([30, 160, 90]);
    const background = center(20, 4);
    expect(center(8, 1)).toEqual(background);

    // Palette colors: the strongest channel of the text is the one that was asked for.
    const strongest = (from: number, to: number) => {
      const sum = [0, 0, 0];
      for (const pixel of pixels(from, to, 0))
        for (const channel of [0, 1, 2])
          sum[channel] =
            (sum[channel] ?? 0) + Math.abs((pixel[channel] ?? 0) - (background[channel] ?? 0));
      return sum.indexOf(Math.max(...sum));
    };
    expect([strongest(0, 3), strongest(4, 9), strongest(10, 14)]).toEqual([0, 1, 2]);

    // Each wide character has ink in both of its cells, and the next cell starts after two of them.
    const ink = (col: number, row: number) =>
      pixels(col, col + 1, row).filter((pixel) =>
        pixel.some((value, channel) => Math.abs(value - (background[channel] ?? 0)) > 60),
      ).length;
    for (const col of [0, 1, 2, 3]) expect(ink(col, 2), `cell ${col}`).toBeGreaterThan(5);
    expect(center(4, 2)).toEqual([200, 30, 60]);
    expect(ink(5, 2)).toBe(0);

    if (compareScreenshots)
      await expect(canvas).toHaveScreenshot(`terminal-${backend}.png`, { maxDiffPixels: 20 });
  });
}

test("downloads wasm only when a terminal opens", async ({ page }) => {
  const wasm: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith(".wasm")) wasm.push(request.url());
  });
  await page.goto(`${origin}/terminal-engine.html?backend=webgl2`, { waitUntil: "networkidle" });
  expect(wasm).toEqual([]);
  await page.getByRole("button", { name: "Open terminal" }).click();
  await expect(page.getByRole("status")).toHaveText("Drawn with webgl2");
  expect(wasm).toHaveLength(2);
});
