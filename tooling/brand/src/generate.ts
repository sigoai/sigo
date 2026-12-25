/**
 * Export all brand assets from the finalized `@sigo/brand` geometry (`pnpm brand:generate`):
 * Write SVGs and rasterize PNGs via sharp. NSH packages the desktop SVG as a macOS app icon.
 * See docs/design/decisions/0042-brand-mark-halftone-s.md for parameters and usage.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { emptyArtSvg, markSvg, type MarkSvgOptions } from "@sigo/brand";
import sharp from "sharp";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

const BLACK = "#000000";
/** Proportion of the mark within the icon backing plate, matching the App Icon board (96 mark in 128 tile). */
const MARK_IN_ICON = 0.75;
/** Corner radius to side length ratio of the rounded plate, matching the board icon. */
const ICON_CORNER = 0.225;

/** Desktop app icon: an 824 px rounded plate on a 1024 px transparent canvas. */
const MAC_ICON_SIZE = 1024;
const MAC_ICON_PLATE = 824;
const MAC_ICON: MarkSvgOptions = {
  size: MAC_ICON_SIZE,
  box: MAC_ICON_PLATE * MARK_IN_ICON,
  variant: "main",
  paint: { kind: "nebula" },
  plate: {
    color: BLACK,
    inset: (MAC_ICON_SIZE - MAC_ICON_PLATE) / 2,
    radius: MAC_ICON_PLATE * ICON_CORNER,
    stroke: { color: "rgba(255,255,255,0.14)", width: MAC_ICON_PLATE / 128 },
  },
};

/** Full-bleed square icon (iOS home screen, apple-touch-icon): OS clips corners, black background, mark occupies 75%. */
function squareIcon(size: number): MarkSvgOptions {
  return {
    size,
    variant: "main",
    paint: { kind: "nebula" },
    box: size * MARK_IN_ICON,
    plate: { color: BLACK },
  };
}

/** Browser tab PNG fallback: black rounded tile with white small variant, legible on both light and dark tab bars. */
function faviconPng(size: number): MarkSvgOptions {
  return {
    size,
    variant: "small",
    paint: { kind: "mono", color: "#FFFFFF" },
    box: size * MARK_IN_ICON,
    plate: { color: BLACK, radius: size * ICON_CORNER },
  };
}

/** Favicon SVG: monochrome small variant, black on light tab bars and white on dark tab bars. */
const FAVICON_SVG: MarkSvgOptions = {
  size: 24,
  variant: "small",
  paint: { kind: "mono", color: BLACK },
  style: "@media (prefers-color-scheme: dark){.mark{fill:#FFFFFF}}",
};

/**
 * Android adaptive icon foreground: 108dp canvas; system mask only guarantees the center 66dp circle is visible.
 * Mark outer circle diameter = box * 21 / 24, so box = 0.625 * canvas keeps the outer circle inside the safe zone.
 */
function androidForeground(size: number): MarkSvgOptions {
  return { size, variant: "main", paint: { kind: "nebula" }, box: size * 0.625 };
}

/**
 * When `png` is set, rasterize to PNG (side length `svg.size`); otherwise write SVG.
 * `opaque` strips the alpha channel: for full-bleed black iOS home screen icons and apple-touch-icon, since App Store rejects icons with alpha.
 */
type Output = { path: string; svg: MarkSvgOptions; png?: "alpha" | "opaque" };

const OUTPUTS: Output[] = [
  // Master SVGs: referenced in other contexts (docs, website, design boards).
  {
    path: "packages/brand/assets/mark.svg",
    svg: { size: 24, variant: "main", paint: { kind: "mono", color: "currentColor" } },
  },
  {
    path: "packages/brand/assets/mark-small.svg",
    svg: { size: 24, variant: "small", paint: { kind: "mono", color: "currentColor" } },
  },
  {
    path: "packages/brand/assets/mark-nebula.svg",
    svg: { size: 24, variant: "main", paint: { kind: "nebula" } },
  },
  { path: "apps/desktop/assets/app-icon.svg", svg: MAC_ICON },
  // Web
  { path: "apps/web/public/favicon.svg", svg: FAVICON_SVG },
  { path: "apps/web/public/favicon-32.png", svg: faviconPng(32), png: "alpha" },
  { path: "apps/web/public/favicon-16.png", svg: faviconPng(16), png: "alpha" },
  { path: "apps/web/public/apple-touch-icon.png", svg: squareIcon(180), png: "opaque" },
  // Mobile (referenced by Expo app.json)
  { path: "apps/mobile/assets/icon.png", svg: squareIcon(1024), png: "opaque" },
  { path: "apps/mobile/assets/adaptive-icon.png", svg: androidForeground(1024), png: "alpha" },
];

async function rasterize(options: MarkSvgOptions, opaque = false): Promise<Buffer> {
  const image = sharp(Buffer.from(markSvg(options))).resize(options.size, options.size);
  return (opaque ? image.flatten({ background: BLACK }) : image)
    .png({ compressionLevel: 9 })
    .toBuffer();
}

function write(path: string, data: string | Buffer) {
  const target = join(ROOT, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
  console.log(`写入 ${path}`);
}

for (const output of OUTPUTS) {
  write(
    output.path,
    output.png ? await rasterize(output.svg, output.png === "opaque") : markSvg(output.svg),
  );
}

// Pictures of the empty pages Desktop draws from files; Web draws the same dots itself (decision 0185).
for (const shape of ["mark", "terminal", "computer", "power"] as const) {
  for (const background of ["dark", "light"] as const) {
    write(
      `apps/desktop/src/ui/assets/empty/${shape}-${background}.svg`,
      emptyArtSvg(shape, background),
    );
  }
}
