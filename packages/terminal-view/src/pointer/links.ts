// Links: OSC 8 hyperlinks (link target provided by the model, SIGO-193) and plain URLs in text.
import type { TerminalCell, TerminalModel } from "../model.ts";
import type { TerminalFileLink } from "../view-api.ts";
import { lineAt } from "./cells.ts";
import type { CellPoint } from "./cells.ts";
import { filePathAt } from "./file-links.ts";

/** A link span on a row in the viewport. */
export interface Link {
  readonly uri: string;
  /** Absolute row. */
  readonly row: number;
  readonly startCol: number;
  readonly endCol: number;
  readonly file?: TerminalFileLink;
}

// Matches the Terminal package's UrlRegexProvider so "which text counts as a link" stays consistent.
const URL_PATTERN =
  /(?:https?:\/\/|mailto:|ftp:\/\/|ssh:\/\/|git:\/\/|tel:|magnet:|gemini:\/\/|gopher:\/\/|news:)[\w\-.~:/?#@!$&*+,;=%]+/gi;
const TRAILING_PUNCTUATION = /[.,;!?)\]]+$/;
const OPENABLE = new Set([
  "http:",
  "https:",
  "mailto:",
  "ftp:",
  "ssh:",
  "git:",
  "tel:",
  "magnet:",
  "gemini:",
  "gopher:",
  "news:",
]);

/** Terminal output is untrusted: allow only the protocols above; reject `javascript:`, `file:`, etc. */
export function isOpenableUri(uri: string): boolean {
  try {
    return OPENABLE.has(new URL(uri).protocol);
  } catch {
    // Invalid URL: do not treat as a link.
    return false;
  }
}

function urlInLine(cells: readonly TerminalCell[], col: number) {
  // Map each cell to one character so index equals column; URLs contain only ASCII, so treat all other characters as spaces.
  const text = cells
    .map((cell) =>
      cell.codepoint > 32 && cell.codepoint < 127 ? String.fromCodePoint(cell.codepoint) : " ",
    )
    .join("");
  for (const match of text.matchAll(URL_PATTERN)) {
    const uri = match[0].replace(TRAILING_PUNCTUATION, "");
    const startCol = match.index;
    const endCol = startCol + uri.length - 1;
    if (uri.length > 8 && col >= startCol && col <= endCol) return { uri, startCol, endCol };
  }
  return null;
}

/** OSC 8 link containing this cell: consecutive cells on the same row with the same `hyperlink_id` form one span. */
function hyperlinkInLine(terminal: TerminalModel, cells: readonly TerminalCell[], col: number) {
  const id = cells[col]?.hyperlink_id ?? 0;
  const uri = id > 0 ? terminal.hyperlinkUri?.(id) : undefined;
  if (uri === undefined) return null;
  let startCol = col;
  while (startCol > 0 && cells[startCol - 1]?.hyperlink_id === id) startCol--;
  let endCol = col;
  while (endCol + 1 < cells.length && cells[endCol + 1]?.hyperlink_id === id) endCol++;
  return { uri, startCol, endCol };
}

function fileLink(file: TerminalFileLink): Link {
  const { row, startCol, endCol } = file;
  return { uri: file.target.value, row, startCol, endCol, file };
}

/** OSC 8 takes precedence over plain text. File candidates require an explicit host capability. */
export function linkAt(terminal: TerminalModel, point: CellPoint, files = false): Link | null {
  const cells = lineAt(terminal, point.row);
  if (!cells?.[point.col]) return null;
  const hyperlink = hyperlinkInLine(terminal, cells, point.col);
  if (hyperlink) {
    const { uri, startCol, endCol } = hyperlink;
    if (files && /^file:/i.test(uri))
      return fileLink({
        target: { kind: "file-uri", value: uri },
        row: point.row,
        startCol,
        endCol,
      });
    return isOpenableUri(uri) ? { ...hyperlink, row: point.row } : null;
  }
  const url = urlInLine(cells, point.col);
  if (url && isOpenableUri(url.uri)) return { ...url, row: point.row };
  if (!files) return null;
  const file = filePathAt(terminal, point);
  return file ? fileLink(file) : null;
}
