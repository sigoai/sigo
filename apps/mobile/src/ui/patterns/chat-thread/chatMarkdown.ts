// Agent prose on the phone (decision 0094): reads the Markdown agents write into blocks the Chat view draws natively.
// The agent Chat uses its existing line-based Markdown subset.

import { linkTarget } from "./linkTarget.ts";

export type ChatInline = {
  readonly kind: "text" | "code" | "bold" | "em" | "link";
  readonly text: string;
  readonly href?: string;
  readonly bold?: true;
  readonly italic?: true;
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
  | { readonly kind: "code"; readonly text: string; readonly language?: string }
  | {
      readonly kind: "table";
      readonly header: readonly (readonly ChatInline[])[];
      readonly rows: readonly (readonly (readonly ChatInline[])[])[];
      readonly align?: readonly ("left" | "center" | "right")[];
    }
  | { readonly kind: "rule" };

const FENCE = /^\s*(`{3,}|~{3,})/;
const HEADING = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const INLINE =
  /(`+)(.+?)\1|\*\*(.+?)\*\*|__(.+?)__|\[([^\]]+)\]\(\s*<?([^\s)>]*)[^)]*\)|\*([^*\s][^*]*?)\*|_([^_\s][^_]*?)_/g;

export function parseInlines(text: string): ChatInline[] {
  const inlines: ChatInline[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) inlines.push({ kind: "text", text: text.slice(last, match.index) });
    const [, , code, bold, boldAlt, link, target, em, emAlt] = match;
    if (code !== undefined) inlines.push({ kind: "code", text: code.trim() || code });
    else if (bold !== undefined || boldAlt !== undefined)
      inlines.push({ kind: "bold", text: bold ?? boldAlt ?? "" });
    else if (link !== undefined) {
      const href = linkTarget(target ?? "");
      inlines.push(href ? { kind: "link", text: link, href } : { kind: "text", text: link });
    } else inlines.push({ kind: "em", text: em ?? emAlt ?? "" });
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

function isTableHeader(line: string, next: string | undefined): boolean {
  return line.includes("|") && next !== undefined && TABLE_DIVIDER.test(next);
}

/** Whether a line ends the paragraph or list item before it. */
const startsBlock = (line: string, next: string | undefined): boolean =>
  line.trim() === "" ||
  FENCE.test(line) ||
  HEADING.test(line) ||
  RULE.test(line) ||
  ITEM.test(line) ||
  QUOTE.test(line) ||
  isTableHeader(line, next);

export function parseChatMarkdown(source: string): ChatBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ChatBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    let block: ChatBlock;
    const line = lines[index] ?? "";
    const next = lines[index + 1];
    const fence = FENCE.exec(line)?.[1];
    if (line.trim() === "") {
      index += 1;
      continue;
    } else if (fence) {
      const body: string[] = [];
      index += 1;
      const closing = new RegExp(`^\\s*${fence.charAt(0)}{${fence.length},}\\s*$`);
      while (index < lines.length && !closing.test(lines[index] ?? ""))
        body.push(lines[index++] ?? "");
      index += 1;
      const language = line.trimStart().slice(fence.length).trim().split(/\s+/)[0];
      block = { kind: "code", text: body.join("\n"), ...(language && { language }) };
    } else if (HEADING.test(line)) {
      block = { kind: "heading", inlines: parseInlines(HEADING.exec(line)?.[1] ?? "") };
      index += 1;
    } else if (RULE.test(line)) {
      block = { kind: "rule" };
      index += 1;
    } else if (isTableHeader(line, next)) {
      const header = cells(line).map(parseInlines);
      const rows: ChatInline[][][] = [];
      index += 2;
      while (index < lines.length && (lines[index] ?? "").includes("|")) {
        const row = cells(lines[index++] ?? "").map(parseInlines);
        rows.push(row);
      }
      block = { kind: "table", header, rows };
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
      block = { kind: "list", items };
    } else if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index] ?? ""))
        quoted.push(QUOTE.exec(lines[index++] ?? "")?.[1] ?? "");
      block = { kind: "quote", inlines: parseInlines(quoted.join(" ").trim()) };
    } else {
      const paragraph = [line.trim()];
      index += 1;
      while (index < lines.length && !startsBlock(lines[index] ?? "", lines[index + 1]))
        paragraph.push((lines[index++] ?? "").trim());
      block = { kind: "paragraph", inlines: parseInlines(paragraph.join(" ")) };
    }
    blocks.push(block);
  }
  return blocks;
}
