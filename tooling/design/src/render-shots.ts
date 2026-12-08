import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { chromium } from "@playwright/test";

import type { Board } from "./boards.ts";
import { readCanvasStylesheets } from "./canvas-stylesheets.ts";
import { boardLoader, renderBoard, type BoardLoader } from "./render.ts";
import { FIXED_THEME, shotsDir, type Shot } from "./shots.ts";

/** Device pixel ratio for screenshots; matches the canvas "PNG 2×" export. */
export const RENDER_DPR = 2;

const BLOB_LINK = /<link\b[^>]*href="(\/_blob\/[0-9a-f]+)"[^>]*>/g;

/** Swaps `/_blob/…` stylesheets for the generated stylesheet bodies in the repo; other head content is kept as-is. */
export function pageHtml(
  root: string,
  load: BoardLoader,
  board: string,
  state: Record<string, string>,
): string {
  const sheets = new Map(
    readCanvasStylesheets(root).map((sheet) => [sheet.blob, join(root, sheet.path)] as const),
  );
  const rendered = renderBoard(load, board, state);
  const head = rendered.head
    .map((line) =>
      line.replace(BLOB_LINK, (_, blob: string) => {
        const path = sheets.get(blob);
        if (!path)
          throw new Error(
            `${board} references ${blob}, which is not recorded in docs/design/canvas-stylesheets.json`,
          );
        return `<style data-sheet="${blob}">${readFileSync(path, "utf8")}</style>`;
      }),
    )
    .join("\n");
  // The canvas mounts child boards directly into the parent board's React tree, with no host box; display: contents reproduces this.
  return `<!doctype html><html lang="${rendered.lang}"><head><meta charset="utf-8">
<style>dc-import{display:contents}html,body{margin:0}</style>
${head}</head><body>${rendered.body}</body></html>`;
}

export type RenderTarget = { board: Board; shot: Shot };

export const renderedPath = (root: string, target: RenderTarget) =>
  join(root, shotsDir(target.board.name), target.shot.file);

/** Uses headless Chromium to capture each target as a PNG at the board's original size × 2, and returns the written files. */
export async function renderShots(
  root: string,
  targets: RenderTarget[],
  options: { out?: (target: RenderTarget) => string; concurrency?: number } = {},
): Promise<string[]> {
  const load = boardLoader(root);
  const browser = await chromium.launch();
  const written: string[] = [];
  try {
    const context = await browser.newContext({
      deviceScaleFactor: RENDER_DPR,
      locale: "en-US",
    });
    const queue = [...targets];
    const worker = async () => {
      const page = await context.newPage();
      for (let target = queue.shift(); target; target = queue.shift()) {
        const { board, shot } = target;
        const size = board.size ?? { width: 1440, height: 900 };
        const state =
          shot.theme === FIXED_THEME ? shot.state : { ...shot.state, theme: shot.theme };
        await page.setViewportSize(size);
        await page.setContent(pageHtml(root, load, board.name, state), { waitUntil: "load" });
        // Wait for Google Fonts to load before capturing, otherwise the CJK fallback font makes the layout jitter
        await page.evaluate("document.fonts.ready.then(() => undefined)");
        const file = options.out?.(target) ?? renderedPath(root, target);
        mkdirSync(dirname(file), { recursive: true });
        await page.screenshot({
          path: file,
          clip: { x: 0, y: 0, ...size },
          animations: "disabled",
        });
        written.push(file);
      }
      await page.close();
    };
    await Promise.all(Array.from({ length: options.concurrency ?? 4 }, worker));
  } finally {
    await browser.close();
  }
  return written;
}
