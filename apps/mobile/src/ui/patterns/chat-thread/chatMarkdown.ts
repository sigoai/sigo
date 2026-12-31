// Reads the Markdown agents and Bots write into blocks the phone draws natively (decision 0094). One pass over the
// lines, as a reply is read on the thread that draws; the test holds it against a full CommonMark parser.
import { completeStreamingMarkdown } from "@sigo/streaming-render";

import {
  DEFINITION,
  NO_DEFINITIONS,
  readDefinitions,
  readInlines,
  type ChatInline,
  type Definitions,
} from "./chatMarkdownInlines.ts";

export type { ChatInline };

export interface ChatListItem {
  /** `•` for a bullet, the number and its dot for an ordered item. */
  readonly marker: string;
  readonly depth: number;
  readonly inlines: readonly ChatInline[];
  /** Whether a task is done; absent on other items. */
  readonly checked?: boolean;
}

export type ChatBlock =
  | { readonly kind: "heading" | "paragraph" | "quote"; readonly inlines: readonly ChatInline[] }
  | { readonly kind: "list"; readonly items: readonly ChatListItem[] }
  | { readonly kind: "code"; readonly text: string; readonly language?: string }
  | {
      readonly kind: "table";
      readonly header: readonly (readonly ChatInline[])[];
      readonly rows: readonly (readonly (readonly ChatInline[])[])[];
    }
  | { readonly kind: "rule" };

/** A stretch of the source and what it draws. */
export interface ChatMarkdownPiece {
  readonly start: number;
  readonly source: string;
  readonly blocks: readonly ChatBlock[];
}

const FENCE = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})[ \t]*(\S*)/;
const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)/;
const QUOTE = /^ {0,3}> ?/;
/** A tab after the mark reaches the fourth column. */
const QUOTE_TAB = /^( {0,3}>) ?\t/;
const TASK = /^\[([ xX])\][ \t]+(?=\S)/;
const TABLE_DIVIDER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const MAY_START_BLOCK = /^ {0,3}[-#>`~*+_\d]/;

/** Quotes and lists inside each other beyond this are shown as written. */
const DEEPEST = 32;

function isBlank(line = ""): boolean {
  for (let at = 0; at < line.length; at += 1) {
    const char = line.charCodeAt(at);
    if (char !== 32 && char !== 9) return false;
  }
  return true;
}

/** The columns of white space a line starts with; a tab reaches the next multiple of four. */
function indentOf(line: string): number {
  let columns = 0;
  for (let at = 0; ; at += 1) {
    const char = line.charCodeAt(at);
    if (char === 32) columns += 1;
    else if (char === 9) columns += 4 - (columns % 4);
    else return columns;
  }
}

/** The line without up to `width` columns of its indent. */
function dedent(line: string, width: number): string {
  let columns = 0;
  let at = 0;
  for (; columns < width; at += 1) {
    const char = line.charCodeAt(at);
    if (char === 32) columns += 1;
    else if (char === 9) columns += 4 - (columns % 4);
    else break;
  }
  return " ".repeat(Math.max(0, columns - width)) + line.slice(at);
}

function cellsOf(line: string): string[] {
  const row = line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "");
  if (!row.includes("\\|")) return row.split("|");
  return row.split(/(?<!\\)\|/).map((cell) => cell.replaceAll("\\|", "|"));
}

const startsTable = (line: string, next: string | undefined): boolean =>
  next !== undefined &&
  line.includes("|") &&
  next.includes("|") &&
  TABLE_DIVIDER.test(next) &&
  cellsOf(line).length === cellsOf(next).length;

/** Whether a line ends the paragraph before it. */
function startsBlock(line: string, next: string | undefined): boolean {
  if (startsTable(line, next)) return true;
  if (!MAY_START_BLOCK.test(line)) return false;
  if (HEADING.test(line) || QUOTE.test(line) || FENCE.test(line) || RULE.test(line)) return true;
  // Only a list that starts at one, so that a year at the start of a line stays in its sentence.
  const [all, , marker = ""] = ITEM.exec(line) ?? [];
  return (
    all !== undefined && all.length < line.length && (marker.length === 1 || /^1[.)]$/.test(marker))
  );
}

/** Whether the lines of a quote or an item end in a paragraph, which may go on without its mark or indent. */
function endsInText(lines: readonly string[]): boolean {
  const last = lines.at(-1) ?? "";
  return !(
    isBlank(last) ||
    HEADING.test(last) ||
    RULE.test(last) ||
    lines.some((line) => FENCE.test(line))
  );
}

function readBlocks(
  lines: readonly string[],
  definitions: Definitions,
  depth: number,
  add: (blocks: readonly ChatBlock[], start: number, end: number) => void,
  level = 0,
): void {
  if (level > DEEPEST) {
    add(
      [{ kind: "paragraph", inlines: [{ kind: "text", text: lines.join("\n") }] }],
      0,
      lines.length,
    );
    return;
  }
  let at = 0;
  while (at < lines.length) {
    const start = at;
    const line = lines[at] ?? "";
    if (isBlank(line)) {
      at += 1;
      continue;
    }
    if (indentOf(line) >= 4) {
      while (at < lines.length && (isBlank(lines[at]) || indentOf(lines[at] ?? "") >= 4)) at += 1;
      while (isBlank(lines[at - 1])) at -= 1;
      const text = lines.slice(start, at).map((one) => dedent(one, 4));
      add([{ kind: "code", text: text.join("\n") }], start, at);
      continue;
    }
    if (startsTable(line, lines[at + 1])) {
      const read = (row: string) =>
        cellsOf(row).map((cell) => readInlines(cell.trim(), definitions));
      const header = read(line);
      const rows: ChatInline[][][] = [];
      at += 2;
      while (at < lines.length && !isBlank(lines[at]) && !startsBlock(lines[at] ?? "", undefined)) {
        const row = read(lines[at] ?? "").slice(0, header.length);
        while (row.length < header.length) row.push([]);
        rows.push(row);
        at += 1;
      }
      add([{ kind: "table", header, rows }], start, at);
      continue;
    }
    if (MAY_START_BLOCK.test(line)) {
      const [, fence, language] = FENCE.exec(line) ?? [];
      if (fence) {
        const indent = indentOf(line);
        const closing = new RegExp(`^ {0,3}${fence.charAt(0)}{${fence.length},}[ \\t]*$`);
        const body: string[] = [];
        at += 1;
        while (at < lines.length && !closing.test(lines[at] ?? ""))
          body.push(dedent(lines[at++] ?? "", indent));
        at = Math.min(at + 1, lines.length);
        add([{ kind: "code", text: body.join("\n"), ...(language && { language }) }], start, at);
        continue;
      }
      if (HEADING.test(line)) {
        const text = line
          .trim()
          .replace(/^#+/, "")
          .replace(/[ \t]#+$/, "")
          .trim();
        at += 1;
        add([{ kind: "heading", inlines: readInlines(text, definitions) }], start, at);
        continue;
      }
      if (RULE.test(line)) {
        at += 1;
        add([{ kind: "rule" }], start, at);
        continue;
      }
      if (QUOTE.test(line)) {
        const quoted: string[] = [];
        while (at < lines.length) {
          const next = lines[at] ?? "";
          // A paragraph may go on without its mark.
          if (
            !QUOTE.test(next) &&
            (isBlank(next) || !endsInText(quoted) || startsBlock(next, undefined))
          )
            break;
          quoted.push(next.replace(QUOTE_TAB, "$1   ").replace(QUOTE, ""));
          at += 1;
        }
        add(readQuote(quoted, definitions, level + 1), start, at);
        continue;
      }
      if (ITEM.test(line)) {
        const list = readList(lines, start, definitions, depth, level + 1);
        at = list.end;
        add(list.blocks, start, at);
        continue;
      }
    }
    if (DEFINITION.test(line)) {
      at += 1;
      continue;
    }
    do at += 1;
    while (
      at < lines.length &&
      !isBlank(lines[at]) &&
      !UNDERLINE.test(lines[at] ?? "") &&
      !startsBlock(lines[at] ?? "", lines[at + 1])
    );
    const text = at === start + 1 ? line : lines.slice(start, at).join("\n");
    const heading = at < lines.length && UNDERLINE.test(lines[at] ?? "");
    if (heading) at += 1;
    const inlines = readInlines(text.trim(), definitions);
    if (inlines.length > 0) add([{ kind: heading ? "heading" : "paragraph", inlines }], start, at);
  }
}

const NEW_LINE: ChatInline = { kind: "text", text: "\n" };

/** A quote is lines of text: a list in it keeps its markers, code and tables follow it. */
function readQuote(lines: readonly string[], definitions: Definitions, level: number): ChatBlock[] {
  const inlines: ChatInline[] = [];
  const after: ChatBlock[] = [];
  const addLine = (line: readonly ChatInline[]) =>
    inlines.push(...(inlines.length > 0 ? [NEW_LINE] : []), ...line);
  readBlocks(
    lines,
    definitions,
    0,
    (blocks) => {
      for (const block of blocks) {
        if (block.kind === "list")
          for (const { depth, marker, inlines: words } of block.items)
            addLine([{ kind: "text", text: `${"   ".repeat(depth)}${marker} ` }, ...words]);
        else if ("inlines" in block) addLine(block.inlines);
        else after.push(block);
      }
    },
    level,
  );
  return [...(inlines.length > 0 ? [{ kind: "quote", inlines } as const] : []), ...after];
}

/** A list as rows. Code, a table or a quote in an item stands between the rows before and after it. */
function readList(
  lines: readonly string[],
  start: number,
  definitions: Definitions,
  depth: number,
  level: number,
): { readonly blocks: readonly ChatBlock[]; readonly end: number } {
  const blocks: ChatBlock[] = [];
  let rows: ChatListItem[] | undefined;
  const addRows = (items: readonly ChatListItem[]) => {
    if (rows) rows.push(...items);
    else blocks.push({ kind: "list", items: (rows = [...items]) });
  };
  let at = start;
  let kind: string | undefined;
  let number: number | undefined;
  while (at < lines.length) {
    const line = lines[at] ?? "";
    const [head, indent = "", marker = "", space = ""] = ITEM.exec(line) ?? [];
    if (head === undefined || (kind !== undefined && !marker.endsWith(kind)) || RULE.test(line))
      break;
    kind = marker.slice(-1);
    const edge = indent.length + marker.length;
    const gap = indentOf(" ".repeat(edge % 4) + space) - (edge % 4);
    const width = edge + (gap === 0 || gap > 4 ? 1 : gap);
    const body = [gap > 4 ? dedent(space, 1) + line.slice(head.length) : line.slice(head.length)];
    for (at += 1; at < lines.length; at += 1) {
      const next = lines[at] ?? "";
      if (isBlank(next)) body.push("");
      else if (indentOf(next) >= width) body.push(dedent(next, width));
      else if (!endsInText(body) || startsBlock(next, lines[at + 1]) || ITEM.test(next)) break;
      else body.push(next.trimStart());
    }
    const task = TASK.exec(body[0] ?? "");
    if (task) body[0] = (body[0] ?? "").slice(task[0].length);

    number = number === undefined ? Number.parseInt(marker, 10) : number + 1;
    const words: ChatInline[] = [];
    const inside: (readonly ChatBlock[])[] = [];
    const [only = ""] = body;
    if (body.length === 1 && !MAY_START_BLOCK.test(only) && indentOf(only) < 4)
      words.push(...readInlines(only.trim(), definitions));
    else
      readBlocks(
        body,
        definitions,
        depth + 1,
        (children) => {
          const [child] = children;
          if (inside.length === 0 && child?.kind === "paragraph")
            words.push(...(words.length > 0 ? [NEW_LINE] : []), ...child.inlines);
          else inside.push(children);
        },
        level,
      );
    addRows([
      {
        marker: marker.length > 1 ? `${number}.` : "•",
        depth,
        inlines: words,
        ...(task && { checked: task[1] !== " " }),
      },
    ]);
    for (const block of inside.flat()) {
      if (block.kind === "list") addRows(block.items);
      else {
        blocks.push(block);
        rows = undefined;
      }
    }
  }
  while (isBlank(lines[at - 1])) at -= 1;
  return { blocks, end: at };
}

export function readChatMarkdown(source: string): ChatMarkdownPiece[] {
  const lines = source.split("\n");
  const pieces: ChatMarkdownPiece[] = [];
  let line = 0;
  let offset = 0;
  const offsetOf = (index: number): number => {
    for (; line < index; line += 1) offset += (lines[line] ?? "").length + 1;
    return offset;
  };
  readBlocks(
    lines,
    source.includes("]:") ? readDefinitions(lines) : NO_DEFINITIONS,
    0,
    (blocks, from, to) => {
      if (blocks.length === 0) return;
      const start = offsetOf(from);
      pieces.push({ start, source: source.slice(start, offsetOf(to) - 1), blocks });
    },
  );
  return pieces;
}

/** Reads a text that may still be growing. What was read before and has not changed keeps its objects. */
export function updateChatMarkdown(
  source: string,
  streaming: boolean,
  previous: readonly ChatMarkdownPiece[] = [],
): ChatMarkdownPiece[] {
  // A definition can turn text in any earlier piece into a link. Without one, only the last two can still change.
  const settled = source.includes("]:") ? [] : previous.slice(0, -2);
  const offset = settled.length > 0 ? (previous.at(-2)?.start ?? 0) : 0;
  const tail = source.slice(offset);
  const read = readChatMarkdown(streaming ? completeStreamingMarkdown(tail) : tail);
  return [
    ...settled,
    ...read.map(({ start, source: text, blocks }) => ({
      start: offset + start,
      source: text,
      blocks,
    })),
  ];
}
