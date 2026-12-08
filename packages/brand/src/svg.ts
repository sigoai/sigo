import { dotsPath, mainMarkDots, nebulaColor, smallMarkDots } from "./mark.ts";

/** Mark rendering style: main or small variant; monochrome takes a color (including `currentColor`), multicolor uses dark-background nebula. */
export type MarkPaint = { kind: "mono"; color: string } | { kind: "nebula" };

/** Main variant supports monochrome or nebula; small variant is monochrome only (16px nebula also uses solid `NEBULA_SMALL`). */
export type MarkVariant =
  | { variant: "main"; paint: MarkPaint }
  | { variant: "small"; paint: Extract<MarkPaint, { kind: "mono" }> };

export type MarkSvgOptions = MarkVariant & {
  /** Output canvas side length (in pixels or viewBox units). */
  size: number;
  /** Side length of the square bounding box for the centered mark; defaults to full canvas. */
  box?: number;
  /** Backing plate: rounded rectangle filling the canvas by default; `stroke` is an inner border (such as the bright rim on dark icons). */
  plate?: {
    color: string;
    inset?: number;
    radius?: number;
    stroke?: { color: string; width: number };
  };
  /** Extra `<style>` inserted into `<svg>`, e.g. for favicons following light/dark color schemes. */
  style?: string;
};

const num = (n: number) => String(Number(n.toFixed(3)));

function markGroup(options: MarkSvgOptions): string {
  const box = options.box ?? options.size;
  const offset = (options.size - box) / 2;
  const scale = box / 24;
  const transform = `translate(${num(offset)} ${num(offset)}) scale(${num(scale)})`;
  if (options.paint.kind === "mono") {
    const dots = options.variant === "main" ? mainMarkDots() : smallMarkDots();
    return `<path class="mark" transform="${transform}" fill="${options.paint.color}" d="${dotsPath(dots)}"/>`;
  }
  const paths = mainMarkDots().map(
    (dot) => `<path fill="${nebulaColor(dot, "dark")}" d="${dotsPath([dot])}"/>`,
  );
  return `<g transform="${transform}">${paths.join("")}</g>`;
}

function plateElement(options: MarkSvgOptions): string {
  const { plate, size } = options;
  if (!plate) return "";
  const inset = plate.inset ?? 0;
  const side = size - 2 * inset;
  const radius = plate.radius ?? 0;
  const rect = `<rect x="${num(inset)}" y="${num(inset)}" width="${num(side)}" height="${num(side)}" rx="${num(radius)}" fill="${plate.color}"/>`;
  if (!plate.stroke) return rect;
  const half = plate.stroke.width / 2;
  return (
    rect +
    `<rect x="${num(inset + half)}" y="${num(inset + half)}" width="${num(side - 2 * half)}" height="${num(side - 2 * half)}" rx="${num(Math.max(0, radius - half))}" fill="none" stroke="${plate.stroke.color}" stroke-width="${num(plate.stroke.width)}"/>`
  );
}

/** Complete SVG image: optional backing plate with centered mark. Output is deterministic and identical for identical options. */
export function markSvg(options: MarkSvgOptions): string {
  const size = num(options.size);
  const style = options.style ? `<style>${options.style}</style>` : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    style +
    plateElement(options) +
    markGroup(options) +
    `</svg>\n`
  );
}
