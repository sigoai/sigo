/**
 * Export all brand assets from the finalized `@sigo/brand` geometry (`pnpm brand:generate`):
 * write SVG first, rasterize PNGs via sharp, and assemble macOS `.icns` directly from PNGs. Output is deterministic and re-runnable.
 * See docs/design/decisions/0042-brand-mark-halftone-s.md for parameters and usage.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { markSvg, NEBULA_SMALL, type MarkSvgOptions } from "@sigo/brand";
import sharp from "sharp";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** Size threshold for the small variant: use the small variant when side length is at most this value. */
const SMALL_MAX = 32;
const BLACK = "#000000";
/** Proportion of the mark within the icon backing plate, matching the App Icon board (96 mark in 128 tile). */
const MARK_IN_ICON = 0.75;
/** Corner radius to side length ratio of the rounded plate, matching the board icon. */
const ICON_CORNER = 0.225;

/** Desktop app icon (macOS): 824 rounded plate on a 1024 canvas (Apple icon template), mark occupies 75% of the plate. */
function macIcon(size: number): MarkSvgOptions {
  const plate = (size * 824) / 1024;
  const frame = {
    size,
    box: plate * MARK_IN_ICON,
    plate: {
      color: BLACK,
      inset: (size - plate) / 2,
      radius: plate * ICON_CORNER,
      stroke: { color: "rgba(255,255,255,0.14)", width: Math.max(1, plate / 128) },
    },
  };
  return size <= SMALL_MAX
    ? { ...frame, variant: "small", paint: { kind: "mono", color: NEBULA_SMALL } }
    : { ...frame, variant: "main", paint: { kind: "nebula" } };
}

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
  { path: "packages/brand/assets/app-icon-macos.svg", svg: macIcon(1024) },
  // Web
  { path: "apps/web/public/favicon.svg", svg: FAVICON_SVG },
  { path: "apps/web/public/favicon-32.png", svg: faviconPng(32), png: "alpha" },
  { path: "apps/web/public/favicon-16.png", svg: faviconPng(16), png: "alpha" },
  { path: "apps/web/public/apple-touch-icon.png", svg: squareIcon(180), png: "opaque" },
  // Mobile (referenced by Expo app.json)
  { path: "apps/mobile/assets/icon.png", svg: squareIcon(1024), png: "opaque" },
  { path: "apps/mobile/assets/adaptive-icon.png", svg: androidForeground(1024), png: "alpha" },
];

/** macOS `.icns` entries: OSType and pixel side length. */
const ICNS_ENTRIES: [string, number][] = [
  ["icp4", 16],
  ["icp5", 32],
  ["ic11", 32],
  ["ic12", 64],
  ["ic07", 128],
  ["ic13", 256],
  ["ic08", 256],
  ["ic14", 512],
  ["ic09", 512],
  ["ic10", 1024],
];

async function rasterize(options: MarkSvgOptions, opaque = false): Promise<Buffer> {
  const image = sharp(Buffer.from(markSvg(options))).resize(options.size, options.size);
  return (opaque ? image.flatten({ background: BLACK }) : image)
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** 8-byte `.icns` chunk header: 4-byte OSType + 4-byte total length including header (big-endian). */
function icnsHeader(type: string, bodyLength: number): Buffer {
  const header = Buffer.alloc(8);
  header.write(type, 0, "ascii");
  header.writeUInt32BE(bodyLength + 8, 4);
  return header;
}

/** Assemble PNG entries into `.icns`: `icns` header + each entry's 4-byte type + 4-byte length + PNG data. */
async function icns(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for (const [type, size] of ICNS_ENTRIES) {
    const png = await rasterize(macIcon(size));
    chunks.push(icnsHeader(type, png.length), png);
  }
  const body = Buffer.concat(chunks);
  return Buffer.concat([icnsHeader("icns", body.length), body]);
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
write("apps/desktop-electron/build/icon.icns", await icns());
