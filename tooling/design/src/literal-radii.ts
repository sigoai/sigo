import { attrLine, type BoardSource, type Snippet } from "./board-source.ts";
import type { Board } from "./boards.ts";

/**
 * Literal radii in Desktop / Web boards (decision 0056). Radii are always written as `var(--radius-*)`;
 * see `WEB_RADIUS_USAGE` in packages/design-tokens for the tiers and their usage.
 *
 * Only boards that use the Desk stylesheet are checked (root element uses `sd-dark` / `sd-light`): iOS and Android boards use their own radius tiers,
 * and the Brand and Foundations boards draw the assets and the tier samples themselves.
 */
export type LiteralRadius = { value: string; line: number };

const DECLARATION =
  /border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius\s*:\s*([^;"'`{}]*)/gi;

const DESK_THEME = /\bsd-(?:dark|light)\b/;

const EXEMPT_GROUPS = new Set(["Brand", "Foundations"]);

/**
 * Radii for the iOS branch inside shared-component boards: the iOS tier is not yet in the board stylesheet, so iOS system values are written for now.
 * Once iOS radius tokens exist (sigo-ios.css produces `--radius-*`), empty this and delete the table.
 */
export const IOS_BRANCH_LITERALS: Readonly<Record<string, readonly string[]>> = {
  RequestCard: ["22px", "12px"],
};

function isLiteral(value: string): boolean {
  const stripped = value.replace(/var\([^)]*\)/g, "").trim();
  if (stripped === "" || stripped === "0" || stripped === "inherit") return false;
  return /\d/.test(stripped);
}

function scan(snippet: Snippet): LiteralRadius[] {
  const found: LiteralRadius[] = [];
  for (const match of snippet.text.matchAll(DECLARATION)) {
    const value = (match[1] ?? "").trim();
    if (!isLiteral(value)) continue;
    const before = snippet.text.slice(0, match.index);
    found.push({ value, line: snippet.line + (before.match(/\n/g)?.length ?? 0) });
  }
  return found;
}

export function checksRadii(board: Board, source: BoardSource): boolean {
  if (board.group !== undefined && EXEMPT_GROUPS.has(board.group)) return false;
  return DESK_THEME.test(source.html);
}

/** Literal radii in a board that are not in the iOS-branch exemption table, sorted by line. */
export function findLiteralRadii(board: Board, source: BoardSource): LiteralRadius[] {
  const snippets: Snippet[] = [...source.styles, ...source.scriptStrings];
  for (const element of source.elements) {
    for (const { name, value } of element.attrs) {
      if (name === "style") snippets.push({ text: value, line: attrLine(element, name) });
    }
  }
  const exempt = new Set(IOS_BRANCH_LITERALS[board.name] ?? []);
  return snippets
    .flatMap(scan)
    .filter(({ value }) => !exempt.has(value))
    .toSorted((a, b) => a.line - b.line);
}
