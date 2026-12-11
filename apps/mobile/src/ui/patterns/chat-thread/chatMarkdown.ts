// Agent prose on the phone (decision 0094): reads the Markdown agents write into blocks the Chat view draws natively.
// shortcut: a line-based subset (headings, paragraphs, lists, fenced code, pipe tables, quotes, rules; code, bold,
// emphasis and link text inline), not CommonMark; switch to a full parser if agents' answers render wrong.

export type ChatInline = {
  readonly kind: "text" | "code" | "bold" | "em" | "link";
  readonly text: string;
  readonly href?: string;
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

// Bot output can contain HTML and media. Only Markdown links enter the navigation path.
const BOT_INLINE =
  /(`+)(.+?)\1|<\/?[A-Za-z][A-Za-z0-9-]*(?:[ \t](?:"[^"]*"|'[^']*'|[^'"<>])*)?\/?>|<!--.*?-->|(!?)\[([^\]]*)\]\((<[^>]*>|(?:[^\s()]|\([^()]*\))*)(?:[ \t]+(?:"[^"]*"|'[^']*'))?\)|\*\*(.+?)\*\*|__(.+?)__|\*([^*\s][^*]*?)\*|_([^_\s][^_]*?)_/g;

function botLinkTarget(destination: string): string | undefined {
  const href = destination.replace(/^<|>$/g, "");
  if (!/^(?:https?:\/\/|mailto:)/i.test(href) || /[\s\\]/.test(href)) return undefined;
  try {
    const url = new URL(href);
    if (url.protocol === "mailto:" ? !url.pathname : !url.hostname) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

function parseBotInlines(text: string): ChatInline[] {
  const inlines: ChatInline[] = [];
  let last = 0;
  for (const match of text.matchAll(BOT_INLINE)) {
    if (match.index > last) inlines.push({ kind: "text", text: text.slice(last, match.index) });
    const [, , code, image, label, destination, bold, boldAlt, em, emAlt] = match;
    if (code !== undefined) {
      inlines.push({ kind: "code", text: code.trim() || code });
    } else if (label !== undefined && destination !== undefined) {
      const href = image || !label ? undefined : botLinkTarget(destination);
      inlines.push(href ? { kind: "link", text: label, href } : { kind: "text", text: label });
    } else if (bold !== undefined || boldAlt !== undefined) {
      inlines.push({ kind: "bold", text: bold ?? boldAlt ?? "" });
    } else if (em !== undefined || emAlt !== undefined) {
      inlines.push({ kind: "em", text: em ?? emAlt ?? "" });
    }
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

function botTableCells(line: string): string[] {
  const parts = line.trim().match(/(?:\\[\\|]|[^|\\]|\\(?![\\|]))+|\|/g) ?? [];
  const result = [""];
  for (const part of parts) {
    if (part === "|") result.push("");
    else result[result.length - 1] = part.replace(/\\\|/g, "|");
  }
  if (result[0] === "") result.shift();
  if (result.at(-1) === "") result.pop();
  return result.map((cell) => cell.trim());
}

function isTableHeader(line: string, next: string | undefined, bot: boolean): boolean {
  return (
    line.includes("|") &&
    next !== undefined &&
    TABLE_DIVIDER.test(next) &&
    (!bot || botTableCells(line).length === botTableCells(next).length)
  );
}

/** Whether a line ends the paragraph or list item before it. */
const startsBlock = (line: string, next: string | undefined, bot: boolean): boolean =>
  line.trim() === "" ||
  FENCE.test(line) ||
  HEADING.test(line) ||
  RULE.test(line) ||
  ITEM.test(line) ||
  QUOTE.test(line) ||
  isTableHeader(line, next, bot);

interface ChatMarkdownBlock {
  readonly block: ChatBlock;
  readonly source: string;
  readonly start: number;
}

export function parseChatMarkdown(source: string): ChatBlock[] {
  return parseChatMarkdownBlocks(source, parseInlines).map(({ block }) => block);
}

export function parseBotMarkdownBlocks(source: string): ChatMarkdownBlock[] {
  return parseChatMarkdownBlocks(source, parseBotInlines, true);
}

function parseChatMarkdownBlocks(
  source: string,
  readInlines: (text: string) => ChatInline[],
  bot = false,
): ChatMarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ChatMarkdownBlock[] = [];
  const starts = [0];
  for (const line of lines) starts.push((starts.at(-1) ?? 0) + line.length + 1);
  let index = 0;

  while (index < lines.length) {
    const firstLine = index;
    let block: ChatBlock;
    const line = lines[index] ?? "";
    const next = lines[index + 1];
    const fence = FENCE.exec(line)?.[0].trim();
    if (line.trim() === "") {
      index += 1;
      continue;
    } else if (fence) {
      const body: string[] = [];
      index += 1;
      const closesFence = bot
        ? (value: string) =>
            value.trim().startsWith(fence) && value.trim().replaceAll(fence.charAt(0), "") === ""
        : (value: string) => FENCE.test(value);
      while (index < lines.length && !closesFence(lines[index] ?? ""))
        body.push(lines[index++] ?? "");
      index += 1;
      block = { kind: "code", text: body.join("\n") };
    } else if (HEADING.test(line)) {
      block = { kind: "heading", inlines: readInlines(HEADING.exec(line)?.[1] ?? "") };
      index += 1;
    } else if (RULE.test(line)) {
      block = { kind: "rule" };
      index += 1;
    } else if (isTableHeader(line, next, bot)) {
      const splitCells = bot ? botTableCells : cells;
      const header = splitCells(line).map(readInlines);
      const rows: ChatInline[][][] = [];
      index += 2;
      while (index < lines.length && (lines[index] ?? "").includes("|")) {
        const row = splitCells(lines[index++] ?? "").map(readInlines);
        rows.push(bot ? header.map((_, column) => row[column] ?? []) : row);
      }
      const align = bot
        ? splitCells(next ?? "").map((cell) =>
            cell.endsWith(":")
              ? cell.startsWith(":")
                ? ("center" as const)
                : ("right" as const)
              : ("left" as const),
          )
        : undefined;
      block = { kind: "table", header, rows, ...(align && { align }) };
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
        while (index < lines.length && !startsBlock(lines[index] ?? "", lines[index + 1], bot))
          body += ` ${(lines[index++] ?? "").trim()}`;
        items.push({
          marker: ordered ? `${marker.slice(0, -1)}.` : "•",
          depth: Math.floor(indent.replace(/\t/g, "  ").length / 2),
          inlines: readInlines(body),
        });
      }
      block = { kind: "list", items };
    } else if (QUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index] ?? ""))
        quoted.push(QUOTE.exec(lines[index++] ?? "")?.[1] ?? "");
      block = { kind: "quote", inlines: readInlines(quoted.join(" ").trim()) };
    } else {
      const paragraph = [line.trim()];
      index += 1;
      while (index < lines.length && !startsBlock(lines[index] ?? "", lines[index + 1], bot))
        paragraph.push((lines[index++] ?? "").trim());
      block = { kind: "paragraph", inlines: readInlines(paragraph.join(" ")) };
    }
    const start = starts[firstLine] ?? 0;
    blocks.push({ block, start, source: lines.slice(firstLine, index).join("\n") });
  }
  return blocks;
}
