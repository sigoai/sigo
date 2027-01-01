/** Dots of the marks, as the boards draw them (decision 0179). */
export interface Dot {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

const SPACE_CELL = 20 / 3;

/** How big a dot is, from 0 to 1, by its column and row counted from the middle one. */
const SPACE_SHAPE_SIZES = {
  "bottom-left": (x: number, y: number) => 1 - (x + 1 + 1 - y) / 4,
  "bottom-right": (x: number, y: number) => 1 - (1 - x + 1 - y) / 4,
  "top-right": (x: number, y: number) => 1 - (1 - x + y + 1) / 4,
  "top-left": (x: number, y: number) => 1 - (x + 1 + y + 1) / 4,
  center: (x: number, y: number) => 1 - (Math.abs(x) + Math.abs(y)) / 2,
  ring: (x: number, y: number) => (x === 0 && y === 0 ? 0 : 0.75),
  cross: (x: number, y: number) => (Math.abs(x) === Math.abs(y) ? 0.85 : 0.1),
  rise: (x: number) => (x + 1) / 2,
} as const;

export type SpaceShape = keyof typeof SPACE_SHAPE_SIZES;

/** The mark of a Space: 3 by 3 dots in a box of 24, by column. */
export function spaceMarkDots(shape: SpaceShape): readonly (readonly Dot[])[] {
  const size = SPACE_SHAPE_SIZES[shape];
  return [-1, 0, 1].map((x) =>
    [-1, 0, 1].map((y) => ({
      x: 12 + SPACE_CELL * x,
      y: 12 + SPACE_CELL * y,
      r: SPACE_CELL * (0.17 + 0.32 * size(x, y)),
    })),
  );
}

/** Columns that stay apart in a row of the sidebar. The Web page draws larger marks with more. */
const BOT_COLUMNS = 7;
const BOT_STEP = 20 / (BOT_COLUMNS - 1);

/**
 * The mark of a Bot: a disc of dots in a box of 24 (`MarkIcon.dc.html`, decision 0269). Their size follows a wave and
 * a soft spot of its own, and goes the whole way from faint to strong. `turn` is how far a Bot that works has closed,
 * from 0, the still mark, to 1: the edge shrinks first and the brightest spot last, to half their strength. Drawn like
 * `botHalftonePath` of `@sigo/bots`, which this app cannot import.
 */
export function botMarkDots(seed: number, turn = 0): readonly Dot[] {
  const angle = seed * 2.39996;
  const frequency = 0.5 + 0.12 * (seed % 3);
  const spot = { x: 4 * Math.cos(seed * 1.9), y: 4 * Math.sin(seed * 1.3) };
  const columns = Array.from({ length: BOT_COLUMNS }, (_, i) => i * BOT_STEP - 10);
  const dots = columns
    .flatMap((x) => columns.map((y) => ({ x, y, away: Math.hypot(x, y) })))
    .filter(({ away }) => away <= 10.6)
    .map(({ x, y, away }) => {
      const across = (x * Math.cos(angle) + y * Math.sin(angle)) * frequency + seed;
      const soft = Math.max(0, 1 - Math.hypot(x - spot.x, y - spot.y) / 10);
      return { x, y, away, soft, level: 0.25 + 0.25 * Math.sin(across) + 0.5 * soft };
    })
    .toSorted((a, b) => b.soft - a.soft || a.away - b.away);
  const levels = dots.map((dot) => dot.level);
  const low = Math.min(...levels);
  const range = Math.max(...levels) - low;
  return dots.map(({ x, y, away, level }, place) => {
    const starts = 0.45 * (1 - place / (dots.length - 1));
    const t = Math.min(1, Math.max(0, (turn - starts) / 0.5));
    const v = ((level - low) / range) * (1 - 0.5 * t * t * (3 - 2 * t));
    const size = BOT_STEP * (0.13 + 0.16 * v + 0.72 * v ** 2 - 0.48 * v ** 3);
    return { x: 12 + x, y: 12 + y, r: Math.min(size, 11.4 - away) };
  });
}

export const TAIL_STEP = 4.6;
const TAIL_ROWS = [0, 1, 2] as const;

/** One column of the tail of a folded row: 3 dots of the same size, thicker to the right. */
export function tailColumns(columns: number): readonly { x: number; r: number; phase: number }[] {
  return Array.from({ length: columns }, (_, i) => ({
    x: 2 + i * TAIL_STEP,
    r: 0.35 + 1.3 * ((i + 1) / columns) ** 1.5,
    phase: (i + 2 - columns) * 0.7,
  }));
}

export const TAIL_Y = TAIL_ROWS.map((row) => 2.4 + row * TAIL_STEP);

/** The light of the front tab lies in the 9px between the tab and its card. */
export const LIGHT_HEIGHT = 9;
/** One dot for each 3.7px, the lower row larger, as light that falls on the card. */
const LIGHT_PITCH = 3.7;
const LIGHT_ROWS = [
  { y: 2.4, r: 0.95 },
  { y: 6.1, r: 1.6 },
] as const;

/** The dots of a light of `width`: they grow towards the middle and end in nothing. */
export function tabLightDots(width: number): readonly Dot[] {
  const count = Math.max(0, Math.round(width / LIGHT_PITCH));
  return Array.from({ length: count }, (_, i) => (i + 0.5) / count).flatMap((t) =>
    LIGHT_ROWS.map((row) => ({
      x: t * width,
      y: row.y,
      r: row.r * Math.sin(Math.PI * t) ** 0.8,
    })).filter((dot) => dot.r > 0.15),
  );
}
