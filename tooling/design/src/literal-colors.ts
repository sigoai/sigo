import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { attrLine, type BoardSource, type Snippet } from "./board-source.ts";
import { DESIGN_DIR } from "./boards.ts";
import { readJsonFile } from "./json-file.ts";

/**
 * Literal colors in boards. Only style positions are checked: color attributes such as style / fill / stroke, `data-props`, and the `<style>` body,
 * and strings in scripts (boards assemble styles in scripts). Template copy is not checked, so that "PR #128" is not mistaken for a color.
 */
export type LiteralColor = { value: string; line: number };

/** Baseline of existing literal colors: board → value → count. It may only shrink, never grow. */
export const LITERAL_BASELINE_PATH = `${DESIGN_DIR}/literal-colors.baseline.json`;

const COLOR_ATTRIBUTES = new Set(["style", "fill", "stroke", "data-props", "bgcolor"]);

// CSS named colors (excluding non-literal values such as transparent, currentcolor, and inherit).
const NAMED = (
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown " +
  "burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan " +
  "darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid " +
  "darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet " +
  "deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro " +
  "ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki " +
  "lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow " +
  "lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray " +
  "lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine " +
  "mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise " +
  "mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab " +
  "orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru " +
  "pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown " +
  "seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan " +
  "teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
).split(" ");

const COLOR_PATTERN = new RegExp(
  [
    // #rgb / #rgba / #rrggbb / #rrggbbaa; must not be preceded by a url( fragment reference, an entity, or an identifier.
    String.raw`(?<![\w&]|url\()#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])`,
    String.raw`(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)`,
    String.raw`(?<![\w$.#-])(?:${NAMED.join("|")})(?![\w(-])`,
  ].join("|"),
  "gi",
);

/** Whether the text contains a literal color. */
export function hasLiteralColor(text: string): boolean {
  return [...text.matchAll(COLOR_PATTERN)].length > 0;
}

const normalize = (value: string) => value.toLowerCase().replace(/\s+/g, "");

function scan(snippet: Snippet): LiteralColor[] {
  const found: LiteralColor[] = [];
  for (const match of snippet.text.matchAll(COLOR_PATTERN)) {
    const before = snippet.text.slice(0, match.index);
    found.push({
      value: normalize(match[0]),
      line: snippet.line + (before.match(/\n/g)?.length ?? 0),
    });
  }
  return found;
}

/** Finds all literal colors in the board, sorted by line number. */
export function findLiteralColors(source: BoardSource): LiteralColor[] {
  const snippets: Snippet[] = [...source.styles, ...source.scriptStrings];
  for (const element of source.elements) {
    for (const { name, value } of element.attrs) {
      if (COLOR_ATTRIBUTES.has(name) || name.endsWith("color")) {
        snippets.push({ text: value, line: attrLine(element, name) });
      }
    }
  }
  return snippets.flatMap(scan).toSorted((a, b) => a.line - b.line);
}

export function countLiteralColors(colors: LiteralColor[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { value } of colors) counts[value] = (counts[value] ?? 0) + 1;
  return Object.fromEntries(Object.entries(counts).toSorted(([a], [b]) => a.localeCompare(b)));
}

export const literalBaselineSchema = z.strictObject({
  $comment: z.string().optional(),
  boards: z.record(z.string(), z.record(z.string(), z.int().positive())),
});

export type LiteralBaseline = z.infer<typeof literalBaselineSchema>;

export type BaselineRead =
  | { ok: true; baseline: LiteralBaseline }
  | { ok: false; problems: string[] };

export function readLiteralBaseline(root: string): BaselineRead {
  const read = readJsonFile(root, LITERAL_BASELINE_PATH, literalBaselineSchema);
  if (read.status === "ok") return { ok: true, baseline: read.data };
  if (read.status === "missing") return { ok: true, baseline: { boards: {} } };
  return { ok: false, problems: read.problems };
}

const BASELINE_COMMENT =
  "Since SIGO-135, boards must not contain literal colors. What is recorded here is the legacy stock at that time, and it may only shrink: once entries are cleared, run pnpm design:baseline to tighten it; do not add entries by hand.";

/**
 * Tightens the baseline against the current boards: each value takes the smaller of the baseline count and the current count; entries that reach zero are removed.
 * It never loosens; newly written literal colors can only be changed to tokens.
 */
export function shrinkLiteralBaseline(
  root: string,
  current: Record<string, Record<string, number>>,
): LiteralBaseline {
  const read = readLiteralBaseline(root);
  if (!read.ok) throw new Error(read.problems.join("\n"));
  const boards: LiteralBaseline["boards"] = {};
  for (const [board, allowed] of Object.entries(read.baseline.boards).toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const kept: Record<string, number> = {};
    for (const [value, count] of Object.entries(allowed)) {
      const now = Math.min(count, current[board]?.[value] ?? 0);
      if (now > 0) kept[value] = now;
    }
    if (Object.keys(kept).length > 0) boards[board] = kept;
  }
  const baseline = { $comment: BASELINE_COMMENT, boards };
  writeFileSync(join(root, LITERAL_BASELINE_PATH), `${JSON.stringify(baseline, null, 2)}\n`);
  return baseline;
}

/** Only used to establish the baseline the first time (SIGO-135 migration): writes the current stock as-is. */
export function writeLiteralBaseline(
  root: string,
  current: Record<string, Record<string, number>>,
): void {
  const boards = Object.fromEntries(
    Object.entries(current)
      .filter(([, counts]) => Object.keys(counts).length > 0)
      .toSorted(([a], [b]) => a.localeCompare(b)),
  );
  writeFileSync(
    join(root, LITERAL_BASELINE_PATH),
    `${JSON.stringify({ $comment: BASELINE_COMMENT, boards }, null, 2)}\n`,
  );
}
