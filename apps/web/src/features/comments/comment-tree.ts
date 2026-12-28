import {
  markdownToProseMirrorJson,
  mentionDisplayText,
  normalizeCalloutVariant,
  normalizeCollabMentionKind,
  readAttachmentPath,
} from "@sigo/collab/schema";
import type { JSONContent } from "@tiptap/core";
import type { Element, ElementContent, Properties, Root } from "hast";

import { rehypeHonestLinks, safeUrl } from "../../ui/code/reply-links.ts";

// Markdown of a comment to the elements that show it. It reads Markdown with the parser of the editor, so a comment
// looks as it did to its author. Only the parser is used: no comment has an editor of its own.

const text = (value: string): ElementContent => ({ type: "text", value });

function element(
  tagName: string,
  children: ElementContent[] = [],
  properties: Properties = {},
): Element {
  return { type: "element", tagName, properties, children };
}

function stringAttr(node: JSONContent, name: string): string {
  const value: unknown = node.attrs?.[name];
  return typeof value === "string" ? value : "";
}

/** The text of a node, for the name of a checkbox. */
function plainText(node: JSONContent): string {
  if (node.type === "text") return node.text ?? "";
  return (node.content ?? []).map(plainText).join("");
}

function linkOf(node: JSONContent): string | undefined {
  const link = node.marks?.find((mark) => mark.type === "link");
  const href: unknown = link?.attrs?.["href"];
  return typeof href === "string" ? href : undefined;
}

const MARK_TAGS: Readonly<Record<string, string>> = {
  bold: "strong",
  italic: "em",
  strike: "s",
  code: "code",
};

function inlineElement(node: JSONContent): ElementContent {
  switch (node.type) {
    case "text": {
      let result = text(node.text ?? "");
      for (const mark of (node.marks ?? []).toReversed()) {
        const tag = MARK_TAGS[mark.type];
        if (tag) result = element(tag, [result]);
      }
      return result;
    }
    case "hardBreak":
      return element("br");
    case "mentionChip":
      return element(
        "span",
        [
          text(
            mentionDisplayText(
              normalizeCollabMentionKind(node.attrs?.["kind"]),
              stringAttr(node, "label"),
            ),
          ),
        ],
        { className: ["sigo-mention-chip"] },
      );
    default:
      return blockElement(node);
  }
}

/** Neighbors with the same link are one link, so that its whole text can be compared with its address. */
function inlineElements(nodes: readonly JSONContent[]): ElementContent[] {
  const result: ElementContent[] = [];
  let open: { readonly href: string; readonly link: Element } | undefined;
  for (const node of nodes) {
    const href = linkOf(node);
    if (href === undefined) {
      open = undefined;
      result.push(inlineElement(node));
      continue;
    }
    if (open?.href !== href) {
      open = { href, link: element("a", [], { href }) };
      result.push(open.link);
    }
    open.link.children.push(inlineElement(node));
  }
  return result;
}

function blockElements(node: JSONContent): ElementContent[] {
  return (node.content ?? []).map(blockElement);
}

const isHead = (row: JSONContent): boolean =>
  (row.content ?? []).every((cell) => cell.type === "tableHeader");

function tableElement(node: JSONContent): Element {
  const rows = node.content ?? [];
  const head = rows.slice(0, 1).filter(isHead);
  const body = rows.slice(head.length);
  return element("table", [
    ...(head.length > 0 ? [element("thead", head.map(blockElement))] : []),
    ...(body.length > 0 ? [element("tbody", body.map(blockElement))] : []),
  ]);
}

function cellElement(tagName: "td" | "th", node: JSONContent): Element {
  const align = stringAttr(node, "align");
  return element(
    tagName,
    blockElements(node),
    align === "center" || align === "right" ? { style: `text-align: ${align}` } : {},
  );
}

function blockElement(node: JSONContent): ElementContent {
  switch (node.type) {
    case "paragraph":
      return element("p", inlineElements(node.content ?? []));
    case "heading":
      return element(`h${String(node.attrs?.["level"] ?? 1)}`, inlineElements(node.content ?? []));
    case "bulletList":
      return element("ul", blockElements(node));
    case "orderedList":
      return element("ol", blockElements(node), { start: Number(node.attrs?.["start"] ?? 1) });
    case "listItem":
      return element("li", blockElements(node));
    case "taskList":
      return element("ul", blockElements(node), { dataType: "taskList" });
    case "taskItem": {
      const [line, ...nested] = node.content ?? [];
      const checkbox = element("input", [], {
        type: "checkbox",
        checked: node.attrs?.["checked"] === true,
        ariaLabel: line ? plainText(line) : "",
      });
      return element("li", [
        element("label", [checkbox]),
        element("div", [...(line ? [blockElement(line)] : []), ...nested.map(blockElement)]),
      ]);
    }
    case "blockquote":
      return element("blockquote", blockElements(node));
    case "callout":
      return element("aside", blockElements(node), {
        dataVariant: normalizeCalloutVariant(node.attrs?.["variant"]),
      });
    case "toggle":
      return element("details", blockElements(node));
    case "toggleSummary":
      return element("summary", inlineElements(node.content ?? []));
    case "codeBlock": {
      const language = stringAttr(node, "language");
      return element("pre", [
        element("code", [text(plainText(node))], {
          ...(language && { className: [`language-${language}`] }),
        }),
      ]);
    }
    case "horizontalRule":
      return element("hr");
    case "table":
      return tableElement(node);
    case "tableRow":
      return element("tr", blockElements(node));
    case "tableHeader":
      return cellElement("th", node);
    case "tableCell":
      return cellElement("td", node);
    case "image": {
      // Not loaded: that would tell its server who reads the comment.
      const src = stringAttr(node, "src");
      const name = stringAttr(node, "alt") || src;
      const upload = readAttachmentPath(src);
      if (upload) return element("img", [], { src: upload, alt: stringAttr(node, "alt") });
      return element("p", [safeUrl(src) ? element("a", [text(name)], { href: src }) : text(name)]);
    }
    default:
      return element("p", [text(plainText(node))]);
  }
}

/** The elements of a comment. Its links open only web pages and mail, and say where they lead. */
export function commentTree(markdown: string): Root {
  const root: Root = {
    type: "root",
    children: blockElements(markdownToProseMirrorJson(markdown)),
  };
  rehypeHonestLinks()(root);
  return root;
}
