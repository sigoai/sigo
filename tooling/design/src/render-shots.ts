import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { chromium, type Page } from "@playwright/test";

import type { Board } from "./boards.ts";
import { readCanvasStylesheets } from "./canvas-stylesheets.ts";
import { FONTS_DIR, bundledFontCss, readBundledFaces } from "./render-fonts.ts";
import { boardLoader, renderBoard, type BoardLoader } from "./render.ts";
import { FIXED_THEME, shotsDir, type Shot } from "./shots.ts";

/** Device pixel ratio for screenshots; matches the canvas "PNG 2×" export. */
export const RENDER_DPR = 2;

/**
 * Pages are served from this origin by request interception; every other request is aborted, so a render never depends on
 * the network. `.invalid` never resolves, so nothing leaks out if interception were bypassed.
 */
const RENDER_ORIGIN = "https://design-render.invalid";
const FONT_PATH = "/fonts/";

/**
 * Chromium switches that remove run-to-run and host variance: raster every tile before a frame is drawn (some boards used to
 * be captured with one tile unrasterized), no LCD / subpixel text, no hinting (Linux hints by default, macOS does not), sRGB output.
 */
export const DETERMINISTIC_ARGS = [
  "--run-all-compositor-stages-before-draw",
  "--disable-partial-raster",
  "--disable-skia-runtime-opts",
  "--disable-lcd-text",
  "--disable-font-subpixel-positioning",
  "--font-render-hinting=none",
  "--force-color-profile=srgb",
  "--hide-scrollbars",
];

const BLOB_LINK = /<link\b[^>]*href="(\/_blob\/[0-9a-f]+)"[^>]*>/g;
/** Google Fonts stylesheets and preconnects in `<helmet>`; the bundled fonts replace them. */
const WEB_FONT_LINK =
  /^<link\b[^>]*href="https:\/\/fonts\.(?:googleapis|gstatic)\.com[^"]*"[^>]*>$/;

/**
 * Swaps `/_blob/...` stylesheets for the generated stylesheet bodies in the repo, drops Google Fonts links, and maps every font
 * family boards use onto the bundled fonts. Other head content is kept as-is.
 */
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
    .filter((line) => !WEB_FONT_LINK.test(line))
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
  // A component board has no page behind it, so it lies on the page color of its theme; a page board covers it.
  const themeClass = /\bs[dia]-(?:dark|light)\b/.exec(rendered.body)?.[0] ?? "";
  // The canvas mounts child boards directly into the parent board's React tree, with no host box; display: contents reproduces this.
  return `<!doctype html><html lang="${rendered.lang}"><head><meta charset="utf-8">
<style>dc-import{display:contents}html,body{margin:0}body[class^="s"]{min-height:100vh;background:var(--surface-grouped,var(--surface-pane))}</style>
<style data-render-fonts>${bundledFontCss(FONT_PATH)}</style>
${head}</head><body class="${themeClass}">${rendered.body}</body></html>`;
}

export type RenderTarget = { board: Board; shot: Shot };

export const renderedPath = (root: string, target: RenderTarget) =>
  join(root, shotsDir(target.board.name), target.shot.file);

const labelOf = (target: RenderTarget) => `${target.board.name} ${target.shot.file}`;

/** Text in a rendered board was drawn with a font that is not bundled, so the image depends on the host's installed fonts. */
export class HostFontError extends Error {
  override name = "HostFontError";
}

/** Fonts Chromium actually used for each text run, read over CDP; returns `family: "text"` for every non-bundled one. */
async function hostFontUses(page: Page): Promise<string[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
    type Node = typeof root;
    const owners: { nodeId: number; text: string }[] = [];
    const walk = (node: Node) => {
      const text = (node.children ?? [])
        .filter((child) => child.nodeType === 3)
        .map((child) => child.nodeValue)
        .join("")
        .trim();
      if (text && !["STYLE", "SCRIPT", "TITLE"].includes(node.nodeName))
        owners.push({ nodeId: node.nodeId, text });
      for (const child of node.children ?? []) walk(child);
    };
    walk(root);
    const reports = await Promise.all(
      owners.map(async (owner) => ({
        owner,
        fonts: (await cdp.send("CSS.getPlatformFontsForNode", { nodeId: owner.nodeId })).fonts,
      })),
    );
    const uses = new Set<string>();
    for (const { owner, fonts } of reports) {
      for (const font of fonts) {
        // Only bundled files can load (every other request is aborted), so a custom font is a bundled one.
        if (font.isCustomFont) continue;
        uses.add(`${font.familyName}: "${owner.text.slice(0, 40)}"`);
      }
    }
    return [...uses];
  } finally {
    await cdp.detach();
  }
}

/** Brings the page to one fixed frame: web fonts loaded, finite animations at their end, infinite ones and transitions cancelled. */
async function settle(page: Page): Promise<void> {
  // A string, because this package type-checks without the DOM library.
  const failed = await page.evaluate<string[]>(`(async () => {
    await document.fonts.ready;
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getTiming().iterations === Infinity) animation.cancel();
      else animation.finish();
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return [...document.fonts].filter((face) => face.status === "error").map((face) => face.family);
  })()`);
  if (failed.length > 0)
    throw new Error(`Bundled fonts failed to load: ${[...new Set(failed)].join(", ")}`);
}

/**
 * Renders each target in headless Chromium at the board's original size x 2 and hands the PNG to `onShot`. Each target expands
 * its board again, so two calls expose run-to-run differences in the board script as well as in the browser.
 * Throws `HostFontError` after the pass when any text was drawn with a font that is not bundled.
 */
export async function renderPngs(
  root: string,
  targets: RenderTarget[],
  onShot: (target: RenderTarget, png: Buffer) => void,
  options: { concurrency?: number } = {},
): Promise<void> {
  const load = boardLoader(root);
  const faces = new Map(readBundledFaces().map((face) => [`${FONT_PATH}${face.file}`, face.file]));
  const browser = await chromium.launch({ args: DETERMINISTIC_ARGS });
  const hostFonts: string[] = [];
  try {
    const context = await browser.newContext({
      deviceScaleFactor: RENDER_DPR,
      locale: "en-US",
      timezoneId: "UTC",
    });
    const pages = new Map<string, string>();
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      const font = url.origin === RENDER_ORIGIN ? faces.get(url.pathname) : undefined;
      const html = url.origin === RENDER_ORIGIN ? pages.get(url.pathname) : undefined;
      if (font) {
        await route.fulfill({
          body: readFileSync(join(FONTS_DIR, font)),
          contentType: "font/woff2",
        });
      } else if (html !== undefined) {
        await route.fulfill({ body: html, contentType: "text/html; charset=utf-8" });
      } else {
        await route.abort("blockedbyclient");
      }
    });
    const queue = [...targets];
    let serial = 0;
    const worker = async () => {
      const page = await context.newPage();
      for (let target = queue.shift(); target; target = queue.shift()) {
        const { board, shot } = target;
        const size = board.size ?? { width: 1440, height: 900 };
        const state =
          shot.theme === FIXED_THEME ? shot.state : { ...shot.state, theme: shot.theme };
        const path = `/board-${(serial += 1)}.html`;
        pages.set(path, pageHtml(root, load, board.name, state));
        await page.setViewportSize(size);
        await page.goto(`${RENDER_ORIGIN}${path}`, { waitUntil: "load" });
        pages.delete(path);
        await settle(page);
        for (const use of await hostFontUses(page))
          hostFonts.push(`${labelOf(target)} draws ${use}`);
        const png = await page.screenshot({
          clip: { x: 0, y: 0, ...size },
          animations: "disabled",
          caret: "hide",
        });
        onShot(target, png);
      }
      await page.close();
    };
    await Promise.all(Array.from({ length: options.concurrency ?? 4 }, worker));
  } finally {
    await browser.close();
  }
  if (hostFonts.length > 0) {
    throw new HostFontError(
      `Text was drawn with host fonts, so the image would differ between machines; use a family mapped in tooling/design/src/render-fonts.ts or bundle a font that covers it:\n${hostFonts.map((line) => `  ${line}`).join("\n")}`,
    );
  }
}

/** Captures each target as a PNG and returns the written files. */
export async function renderShots(
  root: string,
  targets: RenderTarget[],
  options: { out?: (target: RenderTarget) => string; concurrency?: number } = {},
): Promise<string[]> {
  const written: string[] = [];
  await renderPngs(
    root,
    targets,
    (target, png) => {
      const file = options.out?.(target) ?? renderedPath(root, target);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, png);
      written.push(file);
    },
    options.concurrency === undefined ? {} : { concurrency: options.concurrency },
  );
  return written;
}
