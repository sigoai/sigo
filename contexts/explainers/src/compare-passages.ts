import { diffArrays } from "diff";
import { defaultTreeAdapter as tree, parse, type DefaultTreeAdapterTypes as Tree } from "parse5";

type PassageNode = Tree.Element | Tree.TextNode;
const passages = new Set(
  "h1 h2 h3 h4 h5 h6 p pre svg img picture hr caption figcaption dt dd a abbr b cite code del dfn em i ins kbd mark q s samp small span strong sub sup time u var".split(
    " ",
  ),
);
const containers = new Set(
  "html body main article section aside nav header footer div figure details summary ul ol li dl table tbody thead tfoot tr td th blockquote noscript colgroup".split(
    " ",
  ),
);

function readPassages(document: Tree.Document): PassageNode[] {
  const result: PassageNode[] = [];
  const stack = document.childNodes.toReversed();
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    if (tree.isTextNode(node)) {
      if (node.value.trim()) result.push(node);
    } else if (tree.isElementNode(node)) {
      if (passages.has(node.tagName)) result.push(node);
      else if (containers.has(node.tagName)) {
        for (let i = node.childNodes.length - 1; i >= 0; i -= 1) {
          const child = node.childNodes[i];
          if (child) stack.push(child);
        }
      }
    }
  }
  return result;
}

const presentationAttributes = new Set([
  "id",
  "class",
  "style",
  "lang",
  "dir",
  "open",
  "start",
  "reversed",
  "value",
  "colspan",
  "rowspan",
]);

function documentPresentation(document: Tree.Document): string {
  const chunks: unknown[] = [];
  const stack = document.childNodes.toReversed();
  while (stack.length) {
    const node = stack.pop();
    if (!node || !tree.isElementNode(node)) continue;
    if (node.tagName === "style") {
      chunks.push([
        "style",
        node.childNodes.map((child) => (tree.isTextNode(child) ? child.value : "")),
      ]);
      continue;
    }
    if (
      node.tagName === "meta" &&
      node.attrs.some(
        ({ name, value }) => name === "name" && value.toLowerCase() === "color-scheme",
      )
    ) {
      chunks.push(["color-scheme", node.attrs.find(({ name }) => name === "content")?.value]);
      continue;
    }
    if (containers.has(node.tagName)) {
      const attributes = node.attrs.filter(({ name }) => presentationAttributes.has(name));
      if (attributes.length) chunks.push([node.tagName, attributes]);
    }
    if (node.tagName !== "script" && node.tagName !== "template") {
      for (const child of node.childNodes.toReversed()) stack.push(child);
    }
  }
  return JSON.stringify(chunks);
}

function identity(node: PassageNode): string {
  const chunks: string[] = [];
  const stack: (Tree.ChildNode | string)[] = [node];
  while (stack.length) {
    const item = stack.pop();
    if (typeof item === "string") {
      chunks.push(item);
    } else if (item && tree.isTextNode(item)) {
      chunks.push(JSON.stringify(item.value));
    } else if (
      item &&
      tree.isElementNode(item) &&
      item.tagName !== "script" &&
      item.tagName !== "style"
    ) {
      chunks.push(`<${item.tagName}${JSON.stringify(item.attrs)}>`);
      stack.push(`</${item.tagName}>`);
      for (let index = item.childNodes.length - 1; index >= 0; index -= 1) {
        const child = item.childNodes[index];
        if (child) stack.push(child);
      }
    }
  }
  return chunks.join("");
}

export interface PassageChange {
  order: number;
  kind: "added" | "removed" | "modified";
  node: PassageNode;
}

export interface ComparedPassages {
  document: Tree.Document;
  before: Map<PassageNode, PassageChange[]>;
  added: Map<PassageNode, PassageChange>;
  trailing: PassageChange[];
  additionCount: number;
  removalCount: number;
  modificationCount: number;
  presentationChangeOrder: number | undefined;
}

export function comparePassages(
  earlierHtml: string,
  laterHtml: string,
  pairEdits = false,
): ComparedPassages {
  const earlierDocument = parse(earlierHtml, { scriptingEnabled: false });
  const earlier = readPassages(earlierDocument);
  const document = parse(laterHtml, { scriptingEnabled: false });
  const later = readPassages(document);
  const diff = diffArrays(earlier.map(identity), later.map(identity), {
    maxEditLength: 1000,
    timeout: 100,
  }) ?? [
    { removed: true, count: earlier.length },
    { added: true, count: later.length },
  ];
  const before = new Map<PassageNode, PassageChange[]>();
  const added = new Map<PassageNode, PassageChange>();
  const trailing: PassageChange[] = [];
  let order = 0;
  let oldIndex = 0;
  let newIndex = 0;
  let removalCount = 0;
  let modificationCount = 0;
  for (const part of diff) {
    if (part.removed) {
      const next = later[newIndex];
      const marks = earlier.slice(oldIndex, oldIndex + part.count).map((node) => ({
        order: ++order,
        kind: "removed" as const,
        node,
      }));
      if (next) before.set(next, marks);
      else trailing.push(...marks);
      oldIndex += part.count;
      removalCount += part.count;
    } else if (part.added) {
      for (const node of later.slice(newIndex, newIndex + part.count)) {
        const removed = before.get(later[newIndex] ?? node);
        const first = removed?.[0];
        const matches =
          first &&
          tree.isElementNode(first.node) &&
          tree.isElementNode(node) &&
          first.node.tagName === node.tagName;
        if (pairEdits && matches) {
          removed?.shift();
          removalCount -= 1;
          modificationCount += 1;
          added.set(node, { order: first.order, kind: "modified", node });
        } else {
          added.set(node, { order: ++order, kind: "added", node });
        }
      }
      newIndex += part.count;
    } else {
      oldIndex += part.count;
      newIndex += part.count;
    }
  }
  const presentationChanged =
    pairEdits && documentPresentation(earlierDocument) !== documentPresentation(document);
  return {
    document,
    before,
    added,
    trailing,
    additionCount: added.size - modificationCount,
    removalCount,
    modificationCount: modificationCount + Number(presentationChanged),
    presentationChangeOrder: presentationChanged ? order + 1 : undefined,
  };
}

export function changesAtNode(
  passage: ComparedPassages | undefined,
  node: Tree.ChildNode,
): { before: PassageChange[] | undefined; added: PassageChange | undefined } | undefined {
  return passage && (tree.isElementNode(node) || tree.isTextNode(node))
    ? { before: passage.before.get(node), added: passage.added.get(node) }
    : undefined;
}
