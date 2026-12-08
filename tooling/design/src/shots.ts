import { DESIGN_DIR, type Board } from "./boards.ts";
import { stateValues, type BoardEntry } from "./manifest.ts";

/**
 * Export directory: the committed `<Board>.spec.md` files, plus the state screenshots that `pnpm design:render` renders under `<Board>/`.
 * Screenshots are build outputs (gitignored) that can be regenerated from the board source at any time, so they are not recorded and their hashes are not compared.
 */
export const EXPORT_DIR = `${DESIGN_DIR}/export`;
/** Theme segment in the screenshot file name when the board has no theme attribute. */
export const FIXED_THEME = "fixed";

export const specPath = (board: string) => `${EXPORT_DIR}/${board}.spec.md`;
export const shotsDir = (board: string) => `${EXPORT_DIR}/${board}`;

/** One expected state screenshot: a concrete state group from the manifest × one theme. */
export type Shot = { file: string; state: Record<string, string>; theme: string };

const sanitize = (value: string) => value.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");

function slugOf(state: [string, string][]): string {
  if (state.length === 0) return "default";
  return state.map(([axis, value]) => `${sanitize(axis)}-${sanitize(value)}`).join("__");
}

function product(axes: [string, string[]][]): [string, string][][] {
  return axes.reduce<[string, string][][]>(
    (combos, [axis, values]) =>
      combos.flatMap((combo) =>
        values.map((value): [string, string][] => [...combo, [axis, value]]),
      ),
    [[]],
  );
}

/**
 * Expected screenshots of a board. States follow the manifest's record convention: each record is a group of states, and `a|b` expands to concrete values;
 * attributes a record does not write keep the board default; the same state group on different platforms is captured only once. One image per state group × theme.
 */
export function expectedShots(board: Board, entries: BoardEntry[]): Shot[] {
  const order = board.axes.map((axis) => axis.name);
  const seen = new Map<string, [string, string][]>();
  for (const entry of entries) {
    if (entry.board !== board.name) continue;
    const axes = Object.entries(entry.state)
      .toSorted(([a], [b]) => order.indexOf(a) - order.indexOf(b))
      .map(([axis, value]): [string, string[]] => [axis, stateValues(value)]);
    for (const combo of product(axes)) {
      const slug = slugOf(combo);
      if (!seen.has(slug)) seen.set(slug, combo);
    }
  }
  const themes = board.themes.length > 0 ? board.themes : [FIXED_THEME];
  return [...seen].flatMap(([slug, combo]) =>
    themes.map((theme) => ({
      file: `${slug}.${sanitize(theme)}.png`,
      state: Object.fromEntries(combo),
      theme,
    })),
  );
}

/**
 * States `pnpm design:render` renders by default: boards with states recorded in the manifest use `expectedShots`;
 * boards without manifest records (shared components, etc.) render the default state × each theme.
 */
export function renderStates(board: Board, entries: BoardEntry[]): Shot[] {
  const shots = expectedShots(board, entries);
  if (shots.length > 0) return shots;
  const themes = board.themes.length > 0 ? board.themes : [FIXED_THEME];
  return themes.map((theme) => ({ file: `default.${sanitize(theme)}.png`, state: {}, theme }));
}

/** A single state given by the command-line `--state axis=value`. */
export function customShot(state: Record<string, string>, theme: string): Shot {
  const combo = Object.entries(state);
  return { file: `${slugOf(combo)}.${sanitize(theme)}.png`, state, theme };
}
