/**
 * Geometry of the Sigo halftone circle S mark. Parameters follow `docs/design/BrandHalftone.dc.html` (Brand - Sigo mark, finalized),
 * with decisions recorded in `docs/design/decisions/0042-brand-mark-halftone-s.md`. Coordinates are in a 24 x 24 unit canvas centered at (12, 12).
 */

/** A single halftone dot: center and radius in 24 x 24 canvas units. */
export type MarkDot = { x: number; y: number; r: number };

/** Main-mark dots carry color weight and distance to the S for the loading wave. */
export type MainMarkDot = MarkDot & { k: number; distanceToS: number };

/** Canvas center, also the outer circle center. */
export const MARK_CENTER = 12;
/** All dots stay inside this circle: distance from dot center to canvas center + dot radius <= this value. */
export const MARK_OUTER_RADIUS = 10.5;

const CONTRAST = 0.55;
const ARMS = 0.12;
/** Radius of the upper and lower S circles; each spans 270 deg. */
const S_RADIUS = 3.9;
/** Half-width of the square dot grid: 13 x 13 dots with pitch 20 / 12. */
const GRID_HALF = 10;
const GRID_COUNT = 13;

type Point = readonly [number, number];

const clamp = (value: number) => Math.max(0, Math.min(1, value));
const smoothstep = (t: number) => {
  const u = clamp(t);
  return u * u * (3 - 2 * u);
};

/** Centerline of the S: upper circle runs 270 deg counterclockwise from the right; lower circle runs 270 deg clockwise from the top. */
function sLine(): Point[] {
  const out: Point[] = [];
  const c = MARK_CENTER;
  for (let i = 0; i <= 80; i++) {
    const a = ((-270 * i) / 80) * (Math.PI / 180);
    out.push([c + S_RADIUS * Math.cos(a), c - S_RADIUS + S_RADIUS * Math.sin(a)]);
  }
  for (let i = 0; i <= 80; i++) {
    const a = ((-90 + (270 * i) / 80) * Math.PI) / 180;
    out.push([c + S_RADIUS * Math.cos(a), c + S_RADIUS + S_RADIUS * Math.sin(a)]);
  }
  return out;
}

/** Spiral arms: extending outward from both ends of the S in the same direction, centrally symmetric pair from -45 deg over 115 deg, radius 5.5 -> 8.9. */
function armLine(): Point[] {
  const out: Point[] = [];
  const c = MARK_CENTER;
  for (let i = 0; i <= 60; i++) {
    const t = i / 60;
    const angle = ((-45 + 115 * t) * Math.PI) / 180;
    const rho = 5.5 + 3.4 * t;
    out.push([c + rho * Math.cos(angle), c + rho * Math.sin(angle)]);
    out.push([c - rho * Math.cos(angle), c - rho * Math.sin(angle)]);
  }
  return out;
}

const S_LINE = sLine();
const ARM_LINE = armLine();

function nearest(line: readonly Point[], x: number, y: number): number {
  let min = Infinity;
  for (const [px, py] of line) min = Math.min(min, Math.hypot(x - px, y - py));
  return min;
}

/**
 * Main mark: 13 x 13 square dot grid with dot sizes smoothly graded by distance to the S (contrast 0.55), spiral arms 0.12, and background dots fading near the edge.
 * Deterministic on every call, ordered column-major (x then y).
 */
export function mainMarkDots(): MainMarkDot[] {
  const c = MARK_CENTER;
  const step = (2 * GRID_HALF) / (GRID_COUNT - 1);
  const fall = 3.8 - 1.5 * CONTRAST;
  const gamma = 0.95 + 1.1 * CONTRAST;
  const lo = 0.12 - 0.06 * CONTRAST;
  const hi = 0.46 + 0.05 * CONTRAST;
  const dots: MainMarkDot[] = [];
  for (let i = 0; i < GRID_COUNT; i++) {
    for (let j = 0; j < GRID_COUNT; j++) {
      const x = c - GRID_HALF + i * step;
      const y = c - GRID_HALF + j * step;
      const dc = Math.hypot(x - c, y - c);
      if (dc > MARK_OUTER_RADIUS - 0.05) continue;
      const distanceToS = nearest(S_LINE, x, y);
      let k = Math.pow(clamp(1 - distanceToS / fall), gamma);
      k = Math.max(k, ARMS * Math.pow(clamp(1 - nearest(ARM_LINE, x, y) / 2.4), gamma));
      let r = step * (lo + (hi - lo) * k);
      r *= 0.9 + 0.1 * (1 - Math.min(dc, GRID_HALF) / GRID_HALF);
      // Background dots shrink gradually near the edge; dots on the S are affected less.
      const edge = smoothstep((MARK_OUTER_RADIUS - dc) / 3.2);
      r *= edge + (1 - edge) * k * 0.6;
      r = Math.min(r, MARK_OUTER_RADIUS - dc);
      if (r > 0.05) dots.push({ x, y, r, k, distanceToS });
    }
  }
  return dots;
}

/** Radius of S dots and radius/count of outer ring dots for the small variant. */
const SMALL_S_DOT = 1.05;
const SMALL_RING_DOT = 0.75;
const SMALL_RING_COUNT = 20;

/**
 * Small variant (32px and below): hexagonal grid with pitch 2.6 keeping only dots within 1.5 of the S (radius 1.05),
 * plus 20 outer ring dots at radius 10.5 (radius 0.75). Outer ring dots extend past the 10.5 circle while staying inside the 24-unit canvas.
 */
export function smallMarkDots(): MarkDot[] {
  const c = MARK_CENTER;
  const step = 2.6;
  const rowHeight = (step * Math.sqrt(3)) / 2;
  const dots: MarkDot[] = [];
  for (let j = -5; j <= 5; j++) {
    for (let i = -5; i <= 5; i++) {
      const x = c + i * step + (j % 2 === 0 ? 0 : step / 2);
      const y = c + j * rowHeight;
      if (Math.hypot(x - c, y - c) > 8.6) continue;
      if (nearest(S_LINE, x, y) < 1.5) dots.push({ x, y, r: SMALL_S_DOT });
    }
  }
  for (let m = 0; m < SMALL_RING_COUNT; m++) {
    const a = (2 * Math.PI * m) / SMALL_RING_COUNT;
    dots.push({
      x: c + MARK_OUTER_RADIUS * Math.cos(a),
      y: c + MARK_OUTER_RADIUS * Math.sin(a),
      r: SMALL_RING_DOT,
    });
  }
  return dots;
}

const fixed = (n: number) => n.toFixed(2);

/** Serialize dots into a single SVG path (two arcs per dot) with two decimal places, matching the finalized board verbatim. */
export function dotsPath(dots: readonly MarkDot[]): string {
  return dots
    .map(({ x, y, r }) => {
      const radius = `${fixed(r)} ${fixed(r)}`;
      return `M${fixed(x - r)} ${fixed(y)} a${radius} 0 1 0 ${fixed(2 * r)} 0 a${radius} 0 1 0 ${fixed(-2 * r)} 0 Z`;
    })
    .join(" ");
}

/** Nebula color ring: wraps full circle starting from top-left. */
export const NEBULA_STOPS = ["#5B63F0", "#8B5CF6", "#EC4899", "#22D3EE", "#5B63F0"] as const;
/** Solid nebula color for the 16px small variant. */
export const NEBULA_SMALL = "#B9A6FF";
/** Target ink color for darkening on light backgrounds. */
const NEBULA_INK = "#111113";

type Rgb = [number, number, number];

const toRgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;

function mix(from: string, to: string, t: number): string {
  const a = toRgb(from);
  const b = toRgb(to);
  const u = clamp(t);
  return `#${a
    .map((v, i) =>
      Math.round(v + (b[i]! - v) * u)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function ramp(t: number): string {
  const u = clamp(t) * (NEBULA_STOPS.length - 1);
  const i = Math.min(NEBULA_STOPS.length - 2, Math.floor(u));
  return mix(NEBULA_STOPS[i]!, NEBULA_STOPS[i + 1]!, u - i);
}

/**
 * Dot color for the multicolor nebula variant: sampled along the color ring by angle from center (starting top-left),
 * brightened 55% toward white on dark backgrounds and darkened 35% toward #111113 on light backgrounds based on proximity to the S. Returns lowercase `#rrggbb`.
 */
export function nebulaColor(
  dot: Pick<MainMarkDot, "x" | "y" | "k">,
  background: "dark" | "light",
): string {
  const angle = Math.atan2(dot.y - MARK_CENTER, dot.x - MARK_CENTER);
  const t = ((angle + Math.PI * 0.75) / (Math.PI * 2) + 1) % 1;
  return background === "dark"
    ? mix(ramp(t), "#FFFFFF", dot.k * 0.55)
    : mix(ramp(t), NEBULA_INK, dot.k * 0.35);
}

/**
 * Rasterize dots into a `size x size` coverage bitmap (row-major, 0..255) with 4 x 4 supersampling antialiasing.
 * Used where bitmaps are generated in code instead of reading image assets (such as the desktop tray).
 */
export function markCoverage(dots: readonly MarkDot[], size: number): Uint8Array {
  const unit = size / 24;
  const scaled = dots.map(({ x, y, r }) => ({ x: x * unit, y: y * unit, r2: (r * unit) ** 2 }));
  const inside = (px: number, py: number) =>
    scaled.some(({ x, y, r2 }) => (px - x) ** 2 + (py - y) ** 2 <= r2);
  const alpha = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let covered = 0;
      for (let sy = 0; sy < 4; sy++)
        for (let sx = 0; sx < 4; sx++)
          if (inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) covered++;
      alpha[y * size + x] = Math.round((covered / 16) * 255);
    }
  }
  return alpha;
}
