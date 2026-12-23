/** Dots of the marks, as the boards draw them (decision 0179). */
export interface Dot {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

const SPACE_CELL = 20 / 3;

/** How far a dot is from the corner that the Space grows towards. The corners take turns. */
function cornerStep(corner: number, column: number, row: number): number {
  switch (corner % 4) {
    case 0:
      return column + 2 - row;
    case 1:
      return 4 - row - column;
    case 2:
      return 2 - column + row;
    default:
      return row + column;
  }
}

/** The mark of a Space: 3 by 3 dots in a box of 24 that grow towards one corner, by column. */
export function spaceMarkDots(corner: number): readonly (readonly Dot[])[] {
  return [0, 1, 2].map((column) =>
    [0, 1, 2].map((row) => ({
      x: 2 + SPACE_CELL * (column + 0.5),
      y: 2 + SPACE_CELL * (row + 0.5),
      r: SPACE_CELL * (0.17 + 0.32 * (1 - cornerStep(corner, column, row) / 4)),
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

/** How far the light of the front tab reaches, from the row of its name out to its edges. Level with the
 * names it ends before the next one starts, 10 beside the tab. */
const REACH = [13, 13, 34, 64] as const;
/** The same at the left of the first tab, which ends at the edge of its card. */
const REACH_AT_EDGE = [16, 16, 20, 26] as const;
const GLOW_ROWS = 8;
/** From the middle of the tab to its last row, in rows. */
const GLOW_EDGE = 3.5;
const GLOW_COLUMNS = 16;
const GLOW_CENTER_Y = 22;
/** The tab that the dots follow (`StripTab`), and its corner. */
const TAB_HEIGHT = 26;
const TAB_CORNER = 10;

/** Room at each side of the tab for its light. */
export const GLOW_SIDE = 62;
export const GLOW_HEIGHT = 44;

/** The size of a dot `dx` beside the tab, in a row counted from the middle. */
function glowSize(dx: number, row: number, reach: readonly number[]): number {
  const above = Math.abs(row) * TAIL_STEP - (TAB_HEIGHT / 2 - TAB_CORNER);
  const away = above > 0 ? Math.hypot(Math.max(0, dx + TAB_CORNER), above) - TAB_CORNER : dx;
  const far = reach[Math.floor(Math.abs(row))] ?? 0;
  return away <= 0 || far <= 0 ? 0 : 1.5 * Math.max(0, 1 - away / far) ** 1.7;
}

function glowSide(reach: readonly number[]): readonly Dot[] {
  const dots: Dot[] = [];
  for (let row = 0; row < GLOW_ROWS; row += 1) {
    for (let i = 0; i < GLOW_COLUMNS; i += 1) {
      const dx = i * TAIL_STEP - 6.9;
      const r = glowSize(dx, row - GLOW_EDGE, reach);
      if (r > 0.15) dots.push({ x: dx, y: GLOW_CENTER_Y + (row - GLOW_EDGE) * TAIL_STEP, r });
    }
  }
  return dots;
}

const FULL_SIDE = glowSide(REACH);
const EDGE_SIDE = glowSide(REACH_AT_EDGE);

/** The dots around a tab of `width`, with x = 0 at its left edge. */
export function tabGlowDots(width: number, first: boolean): readonly Dot[] {
  const left = (first ? EDGE_SIDE : FULL_SIDE).map(({ x, y, r }) => ({ x: -x, y, r }));
  const right = FULL_SIDE.map(({ x, y, r }) => ({ x: width + x, y, r }));
  // Between the corners there is one row above the tab and one below it, as many as fit.
  const from = 9.2;
  const room = width - 2 * from;
  const count = Math.max(0, Math.round(room / TAIL_STEP));
  const step = count > 0 ? room / count : 0;
  const r = glowSize(-TAB_CORNER, GLOW_EDGE, REACH);
  const edge = GLOW_EDGE * TAIL_STEP;
  const rows = [GLOW_CENTER_Y - edge, GLOW_CENTER_Y + edge].flatMap((y) =>
    Array.from({ length: count }, (_, i) => ({ x: from + (i + 0.5) * step, y, r })),
  );
  return [...left, ...rows, ...right];
}
