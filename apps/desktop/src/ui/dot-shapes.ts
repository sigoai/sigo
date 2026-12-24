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

const BOT_RADIUS = 10;
const BOT_COLUMNS = 9;

/** The mark of a Bot: a disc of dots in a box of 24, with a wave and a soft spot of its own. */
export function botMarkDots(seed: number): readonly Dot[] {
  const step = (2 * BOT_RADIUS) / (BOT_COLUMNS - 1);
  const turn = seed * 2.39996;
  const spot = { x: 12 + 4 * Math.cos(seed * 1.9), y: 12 + 4 * Math.sin(seed * 1.3) };
  const frequency = 0.5 + 0.12 * (seed % 3);
  const dots: Dot[] = [];
  for (let i = 0; i < BOT_COLUMNS; i += 1) {
    for (let j = 0; j < BOT_COLUMNS; j += 1) {
      const x = 12 - BOT_RADIUS + i * step;
      const y = 12 - BOT_RADIUS + j * step;
      const away = Math.hypot(x - 12, y - 12);
      const across = (x - 12) * Math.cos(turn) + (y - 12) * Math.sin(turn);
      const wave = 0.5 + 0.5 * Math.sin(across * frequency + seed);
      const soft = Math.max(0, 1 - Math.hypot(x - spot.x, y - spot.y) / 10);
      const r = Math.min(step * (0.14 + 0.18 * (wave + soft)), 11 - away);
      if (r > 0.12) dots.push({ x, y, r });
    }
  }
  return dots;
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
