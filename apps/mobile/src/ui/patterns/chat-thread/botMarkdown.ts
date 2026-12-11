import { fromMarkdown } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";

import type { ChatBlock, ChatInline, ChatListItem } from "./chatMarkdown.ts";

type BlockNode = ReturnType<typeof fromMarkdown>["children"][number];
type Paragraph = Extract<BlockNode, { type: "paragraph" }>;
type InlineNode = Paragraph["children"][number];
type List = Extract<BlockNode, { type: "list" }>;
type Definitions = ReadonlyMap<string, string>;

function botLinkTarget(href: string): string | undefined {
  if (!/^(?:https?:\/\/|mailto:)/i.test(href) || /[\s\\]/.test(href)) return undefined;
  try {
    const url = new URL(href);
    if (url.protocol === "mailto:" ? !url.pathname : !url.hostname) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

interface InlineStyle {
  readonly bold?: true;
  readonly italic?: true;
  readonly href?: string;
}

function readInlines(
  nodes: readonly InlineNode[],
  definitions: Definitions,
  style: InlineStyle = {},
): ChatInline[] {
  function text(value: string, code = false): ChatInline {
    const { href, bold, italic } = style;
    if (href)
      return { kind: "link", text: value, href, ...(bold && { bold }), ...(italic && { italic }) };
    if (code) return { kind: "code", text: value };
    if (bold) return { kind: "bold", text: value, ...(italic && { italic }) };
    return { kind: italic ? "em" : "text", text: value };
  }

  return nodes.flatMap((node): ChatInline[] => {
    switch (node.type) {
      case "html":
        return [];
      case "strong":
        return readInlines(node.children, definitions, { ...style, bold: true });
      case "emphasis":
        return readInlines(node.children, definitions, { ...style, italic: true });
      case "link":
      case "linkReference": {
        const target = node.type === "link" ? node.url : definitions.get(node.identifier);
        const href = target && botLinkTarget(target);
        return readInlines(node.children, definitions, { ...style, ...(href && { href }) });
      }
      case "image":
      case "imageReference":
        return node.alt ? [text(node.alt)] : [];
      case "inlineCode":
        return [text(node.value, true)];
      case "break":
        return [text("\n")];
      case "text":
        return [text(node.value.replaceAll("\n", " "))];
      default:
        return [];
    }
  });
}

function listItems(list: List, definitions: Definitions, depth = 0): ChatListItem[] {
  return list.children.flatMap((item, index) => {
    const marker = list.ordered ? `${(list.start ?? 1) + index}.` : "•";
    const inlines: ChatInline[] = [];
    const nested: ChatListItem[] = [];
    for (const node of item.children) {
      if (node.type === "list") nested.push(...listItems(node, definitions, depth + 1));
      if (node.type === "paragraph") {
        if (inlines.length) inlines.push({ kind: "text", text: "\n" });
        inlines.push(...readInlines(node.children, definitions));
      }
    }
    return [{ marker, depth, inlines }, ...nested];
  });
}

function readBlock(node: BlockNode, definitions: Definitions): ChatBlock | undefined {
  switch (node.type) {
    case "heading":
    case "paragraph":
      return { kind: node.type, inlines: readInlines(node.children, definitions) };
    case "code":
      return { kind: "code", text: node.value };
    case "thematicBreak":
      return { kind: "rule" };
    case "blockquote":
      return {
        kind: "quote",
        inlines: node.children.flatMap((child, index) =>
          child.type === "paragraph"
            ? [
                ...(index ? [{ kind: "text", text: "\n" } as const] : []),
                ...readInlines(child.children, definitions),
              ]
            : [],
        ),
      };
    case "list":
      return { kind: "list", items: listItems(node, definitions) };
    case "table": {
      const [head, ...body] = node.children;
      if (!head) return undefined;
      const header = head.children.map((cell) => readInlines(cell.children, definitions));
      return {
        kind: "table",
        header,
        rows: body.map((row) =>
          header.map((_, column) => readInlines(row.children[column]?.children ?? [], definitions)),
        ),
        align: node.align?.map((align) => align ?? "left") ?? [],
      };
    }
    default:
      return undefined;
  }
}

function collectDefinitions(
  node: ReturnType<typeof fromMarkdown> | BlockNode,
  definitions: Map<string, string>,
): void {
  if (node.type === "definition" && !definitions.has(node.identifier)) {
    definitions.set(node.identifier, node.url);
  } else if (node.type === "root" || node.type === "blockquote") {
    for (const child of node.children) collectDefinitions(child, definitions);
  } else if (node.type === "list") {
    for (const item of node.children) {
      for (const child of item.children) collectDefinitions(child, definitions);
    }
  }
}

/** Parse to native text and structure. HTML and media destinations never reach the renderer. */
export function parseBotMarkdownBlocks(source: string) {
  try {
    const root = fromMarkdown(source, {
      extensions: [gfmTable()],
      mdastExtensions: [gfmTableFromMarkdown()],
    });
    const definitions = new Map<string, string>();
    collectDefinitions(root, definitions);
    return root.children.flatMap((node) => {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      const block = readBlock(node, definitions);
      if (!block || start === undefined || end === undefined) return [];
      return [{ block, start, source: source.slice(start, end) }];
    });
  } catch (error: unknown) {
    // Deeply nested untrusted Markdown can exhaust the parser's stack.
    if (error instanceof RangeError) return [];
    throw error;
  }
}
