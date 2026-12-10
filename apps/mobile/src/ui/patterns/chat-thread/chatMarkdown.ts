// Agent prose on the phone (decision 0094): reads the Markdown agents write into blocks the Chat view draws natively.
// shortcut: a line-based subset (headings, paragraphs, lists, fenced code, pipe tables, quotes, rules; code, bold,
// emphasis and link text inline), not CommonMark; switch to a full parser if agents' answers render wrong.

export type ChatInline = {
  readonly kind: "text" | "code" | "bold" | "em" | "link";
  readonly text: string;
};

export interface ChatListItem {
  /** `•` for a bullet, the number and its dot for an ordered item. */
  readonly marker: string;
  /** Nesting level from the item's indent. */
  readonly depth: number;
  readonly inlines: readonly ChatInline[];
}

export type ChatBlock =
  | { readonly kind: "heading" | "paragraph" | "quote"; readonly inlines: readonly ChatInline[] }
  | { readonly kind: "list"; readonly items: readonly ChatListItem[] }
  | { readonly kind: "code"; readonly text: string }
  | {
      readonly kind: "table";
      readonly header: readonly (readonly ChatInline[])[];
      readonly rows: readonly (readonly (readonly ChatInline[])[])[];
    }
  | { readonly kind: "rule" };

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const INLINE =
  /(`+)(.+?)\1|\*\*(.+?)\*\*|__(.+?)__|\[([^\]]+)\]\([^)]*\)|\*([^*\s][^*]*?)\*|_([^_\s][^_]*?)_/g;

export function parseInlines(text: string): ChatInline[] {
  const inlines: ChatInline[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) inlines.push({ kind: "text", text: text.slice(last, match.index) });
    const [, , code, bold, boldAlt, link, em, emAlt] = match;
    if (code !== undefined) inlines.push({ kind: "code", text: code.trim() || code });
    else if (bold !== undefined || boldAlt !== undefined)
      inlines.push({ kind: "bold", text: bold ?? boldAlt ?? "" });
    else if (link !== undefined) inlines.push({ kind: "link", text: link });
    else inlines.push({ kind: "em", text: em ?? emAlt ?? "" });
    last = match.index + match[0].length;
  }
  if (last < text.length) inlines.push({ kind: "text", text: text.slice(last) });
  return inlines;
}

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());

/** Whether a line ends the paragraph or list item before it. */
const startsBlock = (line: string, next: string | undefined): boolean =>
  line.trim() === "" ||
  FENCE.test(line) ||
  HEADING.test(line) ||
  RULE.test(line) ||
  ITEM.test(line) ||
  QUOTE.test(line) ||
  (line.includes("|") && next !== undefined && TABLE_DIVIDER.test(next));

export function parseChatMarkdown(source: string): ChatBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ChatBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const next = lines[index + 1];
    if (line.trim() === "") {
      index += 1;
    } else if (FENCE.test(line)) {
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !FENCE.test(lines[index] ?? ""))
        body.push(lines[index++] ?? "");
      index += 1;
      blocks.push({ kind: "code", text: body.join("\n") });
    } else if (HEADING.test(line)) {
      blocks.push({ kind: "heading", inlines: parseInlines(HEADING.exec(line)?.[1] ?? "") });
      index += 1;
    } else if (RULE.test(line)) {
      blocks.push({ kind: "rule" });
      index += 1;
    } else if (line.includes("|") && next !== undefined && TABLE_DIVIDER.test(next)) {
      const header = cells(line).map(parseInlines);
      const rows: ChatInline[][][] = [];
      index += 2;
      while (index < lines.length && (lines[index] ?? "").includes("|"))
        rows.push(cells(lines[index++] ?? "").map(parseInlines));
      blocks.push({ kind: "table", header, rows });
    } else if (ITEM.test(line)) {
      const items: ChatListItem[] = [];
      const ordered = /\d/.test(ITEM.exec(line)?.[2] ?? "");
      while (index < lines.length) {
        const item = ITEM.exec(lines[index] ?? "");
        if (!item || /\d/.test(item[2] ?? "") !== ordered) break;
        const [, indent = "", marker = "", text = ""] = item;
        index += 1;
        // Lazy continuation lines belong to the item.
        let body = text;
        while (index < lines.length && !startsBlock(lines[index] ?? "", lines[index + 1]))
          body += ` ${(lines[index++] ?? "").trim()}`;
        items.push({
          marker: ordered ? `${marker.slice(0, -1)}.` : "•",
          depth: Math.floor(indent.replace(/\t/g, "  ").length / 2),
          inlines: parseInlines(body),
        });
      }
      blocks.push({ kind: "list", items });
    } else if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index] ?? ""))
        quoted.push(QUOTE.exec(lines[index++] ?? "")?.[1] ?? "");
      blocks.push({ kind: "quote", inlines: parseInlines(quoted.join(" ").trim()) });
    } else {
      const paragraph = [line.trim()];
      index += 1;
      while (index < lines.length && !startsBlock(lines[index] ?? "", lines[index + 1]))
        paragraph.push((lines[index++] ?? "").trim());
      blocks.push({ kind: "paragraph", inlines: parseInlines(paragraph.join(" ")) });
    }
  }
  return blocks;
}
