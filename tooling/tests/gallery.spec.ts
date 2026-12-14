import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import {
  GALLERY_ENTRIES,
  GALLERY_THEMES,
  galleryPath,
  type GalleryId,
  type GalleryTheme,
} from "../../apps/web/src/gallery/catalog.ts";
import { GALLERY_NOW } from "../../apps/web/src/gallery/fixtures.ts";
import { KNOWN_VIOLATIONS } from "./gallery-known-violations.ts";
import { galleryOrigin } from "./gallery-server.ts";

// Component Gallery screenshot regression and axe checks (SIGO-136). Guards two classes of regressions:
// 1. Accidental visual changes to components (token references, classes, structure) -- per-page toHaveScreenshot against baselines;
// 2. Accessibility regressions -- run axe on every page with zero WCAG 2.x A/AA violations (existing tracked violations in gallery-known-violations.ts).
// Gallery uses fixed fixtures only, pins the page clock, bundles fonts, and suppresses animations via reducedMotion and screenshot options.
// Screenshot baselines are split by platform: macOS hosts generate *-web-darwin.png; CI and Docker generate *-web-linux.png via the
// official Playwright image (linux/amd64). Linux comparison is enabled only when SIGO_GALLERY_SCREENSHOTS=linux is explicitly set
// to avoid false comparisons on host Linux dev machines; other platforms or unset environments run axe only. See the design-system skill for generation steps.

const axeSource = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
// Platform suffix is appended by Playwright's default snapshotPathTemplate (-web-darwin / -web-linux);
// this only decides whether the current run compares screenshots.
// Darwin baselines are taken on a maintainer's macOS host and differ by a few antialiased pixels from the hosted macOS
// runners, so CI on macOS runs axe only; the gallery-linux job owns the CI screenshot gate.
const SCREENSHOT_PLATFORM =
  process.platform === "darwin" && !process.env.CI
    ? "darwin"
    : process.platform === "linux" && process.env.SIGO_GALLERY_SCREENSHOTS === "linux"
      ? "linux"
      : undefined;
// Per-page allowed pixel diff count, default 0. Popover's rotated arrow edge antialiasing occasionally flickers by 3 pixels
// (1 in 15 reruns), so allow an 8-pixel budget on that page; token or style changes produce much larger diffs.
const SCREENSHOT_TOLERANCE: Partial<Record<GalleryId, number>> = { popover: 8 };

test.use({
  baseURL: galleryOrigin,
  viewport: { width: 1024, height: 768 },
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "UTC",
  // Baselines are produced under software rasterization (SwiftShader): ignore GPU flags enabled by playwright.config.ts for
  // terminal tests (SIGO-192), otherwise GPU-composited antialiasing differs by 1-2 pixels and pixel-exact comparison fails.
  launchOptions: { args: [] },
});

// axe results come from the page and are narrowed as external input, keeping only fields used by assertions.
const axeViolationsSchema = z.array(
  z.object({
    id: z.string(),
    impact: z.string().nullable(),
    help: z.string(),
    nodes: z.array(
      z.object({ target: z.array(z.unknown()), failureSummary: z.string().optional() }),
    ),
  }),
);

async function axeViolations(page: Page, entry: GalleryId, theme: GalleryTheme) {
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async (tags) => {
    const { axe } = window as unknown as {
      axe: { run: (context: Document, options: unknown) => Promise<{ violations: unknown[] }> };
    };
    const result = await axe.run(document, { runOnly: { type: "tag", values: tags } });
    return result.violations;
  }, AXE_TAGS);
  return axeViolationsSchema
    .parse(violations)
    .filter(
      ({ id, nodes }) =>
        !KNOWN_VIOLATIONS.some(
          (known) =>
            known.entry === entry &&
            known.rule === id &&
            known.themes.includes(theme) &&
            nodes.length <= known.nodes,
        ),
    )
    .map(({ id, impact, help, nodes }) => ({
      id,
      impact,
      help,
      nodes: nodes.map(
        ({ target, failureSummary }) => `${target.join(" ")} — ${failureSummary ?? ""}`,
      ),
    }));
}

async function openEntry(
  page: Page,
  id: GalleryId,
  open: "click" | "contextmenu" | undefined,
  theme: GalleryTheme,
) {
  await page.clock.setFixedTime(GALLERY_NOW);
  await page.goto(galleryPath(id, theme));
  await expect(page.locator(`[data-gallery-entry="${id}"]`)).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const trigger = page.locator("[data-gallery-trigger]");
  if (open === "click") await trigger.getByRole("button").first().click();
  if (open === "contextmenu") await trigger.click({ button: "right" });
  // Wait for finite enter/exit animations (near 0 under reduced motion; skip infinite loops like spinners), then wait two frames for popover positioning and ResizeObserver write-backs to settle.
  await page.evaluate(async () => {
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity);
    // Cancelled animations reject `finished` with AbortError; treat as finished.
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
}

/**
 * Page settled: after two frames, no finite-duration animations or transitions are running. When a theme lands on the root
 * element after the first frame, text color starts a transition (near 0 under reduced motion, but finishes on the next frame)
 * that has not started yet when openEntry awaits animations. Infinite loops like spinners are not awaited.
 */
function pageSettled(page: Page) {
  return page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    return !document
      .getAnimations()
      .some(
        (animation) =>
          animation.playState !== "finished" &&
          animation.effect?.getComputedTiming().endTime !== Infinity,
      );
  });
}

for (const entry of GALLERY_ENTRIES) {
  const open = "open" in entry ? entry.open : undefined;
  for (const theme of GALLERY_THEMES) {
    test(`Gallery ${entry.title} (${theme}) matches snapshot with zero axe violations`, async ({
      page,
    }) => {
      await openEntry(page, entry.id, open, theme);

      // These entries start with plain code while the syntax highlighting worker loads.
      if (entry.id === "chat-blocks" || entry.id === "chat-tool-row") {
        await expect(page.locator('[data-syntax="keyword"]').first()).toBeVisible({
          timeout: 15_000,
        });
      }

      // Screenshot first: toHaveScreenshot waits for two consecutive identical frames so the page settles before running axe,
      // preventing axe from sampling misaligned background colors while carousels, split panes, or overlays are still settling.
      if (process.platform === SCREENSHOT_PLATFORM) {
        await expect(page).toHaveScreenshot(`${entry.id}-${theme}.png`, {
          fullPage: true,
          animations: "disabled",
          caret: "hide",
          scale: "css",
          maxDiffPixels: SCREENSHOT_TOLERANCE[entry.id] ?? 0,
        });
      } else {
        // Platforms without screenshot comparison (Linux CI) lack toHaveScreenshot's "two identical frames" wait; wait for the page to settle before running axe anyway,
        // otherwise axe may measure the light-theme text color at the start of a theme-switch transition.
        await expect.poll(() => pageSettled(page)).toBe(true);
      }

      expect(await axeViolations(page, entry.id, theme)).toEqual([]);
    });
  }
}

test("PaneCard exposes current surface to body: focused surface-pane, unfocused surface-pane-dim, solo surface-pane-solo (decision 0138)", async ({
  page,
}) => {
  await openEntry(page, "pane-card", undefined, "dark");
  const { cards, soloCard, tokens } = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const read = (name: string) => root.getPropertyValue(name).trim();
    const allCards = [...document.querySelectorAll<HTMLElement>('[data-slot="pane-card"]')];
    const solo = allCards.find((card) => card.dataset["solo"] === "true");
    return {
      cards: allCards.slice(0, 2).map((card) => ({
        focused: card.dataset["focused"],
        surface: getComputedStyle(card).getPropertyValue("--pane-card-surface").trim(),
      })),
      soloCard: solo
        ? {
            focused: solo.dataset["focused"],
            solo: solo.dataset["solo"],
            surface: getComputedStyle(solo).getPropertyValue("--pane-card-surface").trim(),
          }
        : null,
      tokens: {
        pane: read("--surface-pane"),
        dim: read("--surface-pane-dim"),
        solo: read("--surface-pane-solo"),
      },
    };
  });
  expect(cards).toEqual([
    { focused: "true", surface: tokens.pane },
    { focused: "false", surface: tokens.dim },
  ]);
  expect(soloCard).toEqual({
    focused: "true",
    solo: "true",
    surface: tokens.solo,
  });
});
