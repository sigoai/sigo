import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";

import { chromium, type Browser, type Page } from "@playwright/test";
import { z } from "zod";

import type {
  ConformanceRequest,
  ImplementationCapture,
  ImplementationSource,
} from "./conformance.ts";
import { errorMessage } from "./errors.ts";
import { DETERMINISTIC_ARGS, RENDER_DPR } from "./render-shots.ts";
import { FIXED_THEME } from "./shots.ts";

/**
 * Implementation screenshots from the Web component Gallery (`gallery:<page id>` fixtures). Each board state is matched to a
 * `[data-gallery-state]` block on the page by its `axis=value` code, and the block's demo area is captured at the board
 * render's 2x pixel ratio, with the Gallery's pinned clock, reduced motion and the board theme.
 */

/** Built Gallery site written by `vite build --config vite.gallery.config.ts`, relative to the repo root. */
export const GALLERY_DIST = "apps/web/node_modules/.cache/sigo-gallery";
const GALLERY_SHELL_FIXTURES = "apps/web/src/gallery/fixtures-shell.ts";
/** The built site is served from this origin by request interception, so capture needs no server or network. */
const GALLERY_ORIGIN = "https://design-gallery.invalid";
/** Same viewport as the Gallery screenshot baselines (tooling/tests/gallery.spec.ts). */
const VIEWPORT = { width: 1024, height: 768 };

const codesSchema = z.array(z.string());
const clipSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

function statePairs(code: string): [string, string][] {
  return code
    .split(/\s+/)
    .filter(Boolean)
    .map((token): [string, string] => {
      const separator = token.indexOf("=");
      return separator === -1
        ? [token, "true"]
        : [token.slice(0, separator), token.slice(separator + 1)];
    });
}

/**
 * The Gallery block code (`data-gallery-state`) that shows `state`: every `axis=value` it names for an axis of the state must
 * agree (a bare `axis` means `axis=true`), it must agree on at least one axis, and among those the block agreeing on the most
 * axes wins, the first on a tie. Returns undefined when no block qualifies.
 */
export function matchGalleryState(
  codes: readonly string[],
  state: Record<string, string>,
): string | undefined {
  let best: { code: string; score: number } | undefined;
  for (const code of codes) {
    let score = 0;
    let contradicts = false;
    for (const [axis, value] of statePairs(code)) {
      const expected = state[axis];
      if (expected === undefined) continue;
      if (expected === value) score += 1;
      else contradicts = true;
    }
    if (contradicts || score === 0) continue;
    if (best === undefined || score > best.score) best = { code, score };
  }
  return best?.code;
}

/** The instant the Gallery pins its clock to (`GALLERY_NOW`), read from the fixtures file. */
function galleryNow(root: string): Date {
  const source = readFileSync(join(root, GALLERY_SHELL_FIXTURES), "utf8");
  const match = /GALLERY_NOW\s*=\s*new Date\("([^"]+)"\)/.exec(source);
  if (!match?.[1])
    throw new Error(`${GALLERY_SHELL_FIXTURES} no longer defines GALLERY_NOW as new Date("...")`);
  return new Date(match[1]);
}

function buildGallery(root: string) {
  execFileSync(
    "pnpm",
    [
      "--filter",
      "@sigo/web",
      "exec",
      "vite",
      "build",
      "--config",
      "vite.gallery.config.ts",
      "--logLevel",
      "warn",
    ],
    { cwd: root, stdio: ["ignore", "ignore", "pipe"] },
  );
}

/** First error line of a failed Gallery build, with the usual fix for unbuilt workspace packages. */
function buildFailure(error: unknown): string {
  const output = error instanceof Error && "stderr" in error ? error.stderr : undefined;
  const stderr =
    typeof output === "string" ? output : Buffer.isBuffer(output) ? output.toString("utf8") : "";
  const detail =
    stderr
      .split("\n")
      .map((text) => text.trim())
      .find(
        (text) =>
          /failed to resolve|^Error:/i.test(text) && !text.startsWith("Error: Build failed"),
      ) ??
    errorMessage(error).split("\n")[0] ??
    "unknown error";
  return /failed to resolve/i.test(detail)
    ? `${detail} (build the workspace packages first: pnpm turbo run build --filter=@sigo/web^...)`
    : detail;
}

async function serveDist(root: string, browser: Browser) {
  const dist = join(root, GALLERY_DIST);
  const context = await browser.newContext({
    viewport: VIEWPORT,
    deviceScaleFactor: RENDER_DPR,
    locale: "en-US",
    timezoneId: "UTC",
    reducedMotion: "reduce",
  });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const path = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
    const file = join(dist, path);
    if (url.origin !== GALLERY_ORIGIN || !file.startsWith(dist) || !existsSync(file)) {
      await route.abort("blockedbyclient");
      return;
    }
    await route.fulfill({
      body: readFileSync(file),
      contentType: CONTENT_TYPES[extname(file)] ?? "application/octet-stream",
    });
  });
  return context;
}

/** Finishes finite animations, cancels infinite ones and waits two frames, like the board renderer. */
async function settle(page: Page) {
  // A string, because this package type-checks without the DOM library.
  await page.evaluate(`(async () => {
    await document.fonts.ready;
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getTiming().iterations === Infinity) animation.cancel();
      else animation.finish();
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  })()`);
}

/** Union rectangle of the demo area's children, in CSS pixels; the demo area itself spans the page width. */
async function demoClip(page: Page, code: string) {
  const clip = await page.evaluate(
    `((code) => {
      const block = [...document.querySelectorAll("[data-gallery-state]")].find((node) => node.getAttribute("data-gallery-state") === code);
      const demo = block?.querySelector(":scope > div");
      const rects = [...(demo?.children ?? [])].map((child) => child.getBoundingClientRect()).filter((rect) => rect.width > 0 && rect.height > 0);
      if (rects.length === 0) return undefined;
      const x = Math.min(...rects.map((rect) => rect.left + window.scrollX));
      const y = Math.min(...rects.map((rect) => rect.top + window.scrollY));
      const right = Math.max(...rects.map((rect) => rect.right + window.scrollX));
      const bottom = Math.max(...rects.map((rect) => rect.bottom + window.scrollY));
      return { x, y, width: right - x, height: bottom - y };
    })(${JSON.stringify(code)})`,
  );
  return clipSchema.optional().parse(clip ?? undefined);
}

const missing = (reason: string): ImplementationCapture => ({ status: "missing", reason });

/**
 * The Gallery source. With `origin`, pages come from an already running Gallery server; otherwise the Gallery is built once and
 * served from disk. Anything that prevents capture (no browser, build failure, unknown page, no matching block) makes the
 * affected states `missing` with the reason.
 */
export function gallerySource(
  root: string,
  options: { origin?: string } = {},
): ImplementationSource {
  return {
    kind: "gallery",
    // The demo area keeps the Gallery's frame and padding; the board render keeps its own padding.
    crop: true,
    capture: async (requests) => {
      if (requests.length === 0) return [];
      if (!existsSync(chromium.executablePath()))
        return requests.map(() =>
          missing("Chromium is not installed (pnpm exec playwright install chromium)"),
        );
      const origin = options.origin?.replace(/\/$/, "") ?? GALLERY_ORIGIN;
      if (options.origin === undefined) {
        try {
          buildGallery(root);
        } catch (error) {
          return requests.map(() => missing(`Building the Gallery failed: ${buildFailure(error)}`));
        }
      }
      const now = galleryNow(root);
      const browser = await chromium.launch({ args: DETERMINISTIC_ARGS });
      try {
        const context = await serveDist(root, browser);
        const pages = new Map<string, { page: Page; codes: string[] } | string>();

        /** Opens one Gallery page per page id and theme (cached); a string is why it did not load. */
        async function openGalleryPage(id: string, theme: string) {
          const key = `${id}/${theme}`;
          const known = pages.get(key);
          if (known !== undefined) return known;
          const page = await context.newPage();
          await page.clock.setFixedTime(now);
          let opened: { page: Page; codes: string[] } | string;
          try {
            await page.goto(
              `${origin}/gallery.html?entry=${encodeURIComponent(id)}&theme=${theme}`,
            );
            await page.locator(`[data-gallery-entry="${id}"]`).waitFor({ timeout: 10_000 });
            await settle(page);
            const codes = codesSchema.parse(
              await page.evaluate(
                `[...document.querySelectorAll("[data-gallery-state]")].map((node) => node.getAttribute("data-gallery-state"))`,
              ),
            );
            opened = { page, codes };
          } catch (error) {
            await page.close();
            const detail = errorMessage(error).replace(/\s+/g, " ").slice(0, 200);
            opened = `Gallery page ${id} did not load: ${detail}`;
          }
          pages.set(key, opened);
          return opened;
        }

        async function captureState(request: ConformanceRequest): Promise<ImplementationCapture> {
          if (request.fixture.kind !== "gallery")
            return missing(`The Gallery source cannot capture ${request.fixture.kind} fixtures`);
          const { id } = request.fixture;
          const theme = request.shot.theme === FIXED_THEME ? "dark" : request.shot.theme;
          if (theme !== "dark" && theme !== "light")
            return missing(`The Gallery has no ${theme} theme`);
          const opened = await openGalleryPage(id, theme);
          if (typeof opened === "string") return missing(opened);
          const code = matchGalleryState(opened.codes, request.shot.state);
          if (code === undefined)
            return missing(
              `Gallery page ${id} has no block whose data-gallery-state matches this state`,
            );
          const clip = await demoClip(opened.page, code);
          if (clip === undefined) return missing(`Gallery block "${code}" on page ${id} is empty`);
          const png = await opened.page.screenshot({
            clip,
            fullPage: true,
            animations: "disabled",
            caret: "hide",
          });
          return { status: "captured", png };
        }

        const results: ImplementationCapture[] = [];
        for (const request of requests) {
          results.push(await captureState(request));
        }
        return results;
      } finally {
        await browser.close();
      }
    },
  };
}
