// Smart word selection on double-click (SIGO-192): when a double-click lands on a link, Ghostty's Surface replaces word selection
// with the recognized link span (src/Surface.zig double-click branch + linkAtPin). Default link rules follow the regexes in
// src/config/url.zig: scheme URLs, rooted/dot-prefixed relative paths, and dotted bare relative paths. Ported branch-by-branch here.
// Differences from Ghostty: inspects only this single row (no soft-wrap crossing); `\w` matches ASCII only (oniguruma `\w` matches Unicode letters).
import type { TerminalModel } from "../model.ts";
import { cellText, lineAt } from "./cells.ts";
import type { CellPoint } from "./cells.ts";

const schemes = String.raw`https?:\/\/|mailto:|ftp:\/\/|file:|ssh:|git:\/\/|ssh:\/\/|tel:|magnet:|ipfs:\/\/|ipns:\/\/|gemini:\/\/|gopher:\/\/|news:`;
const ipv6 = String.raw`(?:\[[:0-9a-fA-F]+(?:[:0-9a-fA-F]*)+\](?::[0-9]+)?)`;
const schemeChars = String.raw`[\w\-.~:\/?#@!$&*+,;=%]`;
const pathChars = String.raw`[\w\-.~:\/?#@!$&*+;=%]`;
const bracketSuffix = String.raw`(?:[\(\[]\w*[\)\]])?`;
const noTrailingPunctuation = String.raw`(?<![,.])`;
const noTrailingColon = String.raw`(?<!:)`;
const dotted = String.raw`(?=[\w\-.~:\/?#@!$&*+;=%]*\.)`;
const undotted = String.raw`(?![\w\-.~:\/?#@!$&*+;=%]*\.)`;
const dottedSpaces = String.raw`(?:(?<!:) (?!\w+:\/\/)(?!\.{0,2}\/)(?!~\/)[\w\-.~:\/?#@!$&*+;=%]*[\/.])*`;
const anySpaces = String.raw`(?:(?<!:) (?!\w+:\/\/)(?!\.{0,2}\/)(?!~\/)[\w\-.~:\/?#@!$&*+;=%]+)*`;
const rootedPrefix = String.raw`(?:\.\.\/|\.\/|(?<!\w)~\/|(?:[\w][\w\-.]*\/)*(?<!\w)\$[A-Za-z_]\w*\/|\.[\w][\w\-.]*\/|(?<![\w~\/])\/(?!\/))`;
const bareRelativePrefix = String.raw`(?<!\$\d*)(?<!\w)[\w][\w\-.]*\/`;

const SMART_PATTERN = new RegExp(
  [
    `(?:${schemes})(?:${ipv6}|${schemeChars}+${bracketSuffix})+${noTrailingPunctuation}`,
    `${rootedPrefix}(?:${dotted}${pathChars}+${dottedSpaces}${noTrailingColon}|${undotted}${pathChars}+${anySpaces}${noTrailingColon})`,
    `${dotted}${bareRelativePrefix}${pathChars}+${noTrailingColon}`,
  ].join("|"),
  "g",
);

/** URL / path span in a line of text containing character index `col` (character index equals column). */
export function smartRangeInText(
  text: string,
  col: number,
): { startCol: number; endCol: number } | null {
  for (const match of text.matchAll(SMART_PATTERN)) {
    const startCol = match.index;
    const endCol = startCol + match[0].length - 1;
    if (col >= startCol && col <= endCol) return { startCol, endCol };
    if (startCol > col) break;
  }
  return null;
}

/** Column span of the URL / path at a cell, or null if none. Maps each cell to one character; wide chars and multi-codepoint graphemes are treated as non-matching. */
export function smartRangeAt(
  terminal: TerminalModel,
  point: CellPoint,
): { startCol: number; endCol: number } | null {
  const cells = lineAt(terminal, point.row);
  if (!cells?.[point.col]) return null;
  const text = cells
    .map((cell, col) => {
      const glyph = cellText(terminal, point.row, col, cell);
      return glyph.length === 1 ? glyph : "\u0001";
    })
    .join("");
  return smartRangeInText(text, point.col);
}
