import {
  defaultTreeAdapter as tree,
  html as parserHtml,
  parse,
  type DefaultTreeAdapterTypes,
} from "parse5";

import {
  changesAtNode,
  comparePassages,
  type ComparedPassages,
  type PassageChange,
} from "./compare-passages.ts";
import { imageCandidates } from "./image-candidates.ts";
import { PUBLIC_REVIEW_BRIDGE, PUBLIC_REVIEW_BRIDGE_HASH } from "./public-review-bridge.ts";
import {
  EXPLAINER_OVERLAY_BRIDGE,
  EXPLAINER_OVERLAY_HASH,
  EXPLAINER_READER_BRIDGE,
  EXPLAINER_READER_HASH,
  MOBILE_EXPLAINER_READER_BRIDGE,
  MOBILE_EXPLAINER_READER_HASH,
} from "./reader-bridge.ts";

const HTML_TAGS = new Set(
  (
    "a abbr article aside b blockquote br caption cite code col colgroup dd del details dfn div dl dt em " +
    "figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd li main mark nav ol p picture pre q " +
    "s samp section small source span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr"
  ).split(" "),
);
const SVG_TAGS = new Set(
  (
    "svg g defs symbol use path circle ellipse line polyline polygon rect text tspan textPath title desc " +
    "linearGradient radialGradient stop clipPath mask marker pattern image"
  ).split(" "),
);
const VOID_TAGS = new Set(["br", "col", "hr", "img", "source", "wbr"]);
const HTML_ATTRIBUTES = new Set([
  "id",
  "class",
  "title",
  "role",
  "lang",
  "dir",
  "alt",
  "width",
  "height",
  "open",
  "colspan",
  "rowspan",
  "scope",
  "start",
  "reversed",
  "value",
  "datetime",
  "media",
  "type",
]);
const SVG_ATTRIBUTES = new Set(
  (
    "viewBox preserveAspectRatio width height x y x1 x2 y1 y2 cx cy r rx ry d points transform " +
    "fill stroke fill-rule fill-opacity stroke-width stroke-linecap stroke-linejoin stroke-dasharray " +
    "stroke-opacity opacity clip-path clip-rule mask vector-effect offset stop-color stop-opacity " +
    "text-anchor dominant-baseline font-size font-family font-weight letter-spacing textLength " +
    "marker-start marker-mid marker-end markerWidth markerHeight refX refY orient gradientUnits " +
    "gradientTransform patternUnits patternTransform fx fy fr"
  ).split(" "),
);
const EMBEDDED_IMAGE = /^data:image\/(?:png|gif|jpeg|webp|avif|svg\+xml|x-icon)[;,]/i;

type Node = DefaultTreeAdapterTypes.ChildNode;

interface ReviewMarkers {
  byNode: ReadonlyMap<Node, readonly number[]>;
  ids: ReadonlySet<number>;
}

function findingMarker(id: number): string {
  return `<mark data-sigo-finding="${id}" role="note" aria-label="Finding ${id}" tabindex="-1">${id}</mark>`;
}

function escape(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function explainerExternalLink(value: string): string | undefined {
  try {
    const target = new URL(value);
    if (target.protocol === "https:" || target.protocol === "http:") return target.href;
  } catch {
    // Only absolute HTTP links are passed through to the app.
  }
}

function attr(key: string, text: string): string {
  return ` ${key}="${escape(text)}"`;
}

function safeAttribute(tag: string, name: string, value: string, svg: boolean): string {
  if (name === "style") return attr("data-sigo-style", value);
  if (name === "href") {
    if (value.startsWith("#") && (tag === "a" || tag === "use" || tag === "textPath")) {
      return attr("href", value);
    }
    if (tag === "image" && EMBEDDED_IMAGE.test(value)) return attr("href", value);
    const link = tag === "a" && explainerExternalLink(value);
    return link ? attr("data-sigo-link", link) + ' href="#"' : "";
  }
  if (name === "src" && tag === "img" && EMBEDDED_IMAGE.test(value)) return attr(name, value);
  if (name === "srcset" && (tag === "img" || tag === "source")) {
    const candidates = [...imageCandidates(value)];
    if (candidates.length && candidates.every((url) => EMBEDDED_IMAGE.test(url)))
      return attr(name, value);
  }
  if (name === "sizes" && (tag === "img" || tag === "source")) return attr(name, value);
  if (
    HTML_ATTRIBUTES.has(name) ||
    (svg && SVG_ATTRIBUTES.has(name)) ||
    /^aria-[a-z-]+$/.test(name) ||
    (/^data-[a-z0-9_-]+$/.test(name) && !name.startsWith("data-sigo-"))
  ) {
    return attr(name, value);
  }
  return "";
}

interface StaticDocument {
  markup: string;
  htmlAttributes: string;
  bodyAttributes: string;
  colorScheme: string;
}

function changeMarker({ order, kind }: PassageChange): string {
  const tag = kind === "removed" ? "del" : "ins";
  return `<${tag} data-sigo-change="${order}" data-sigo-change-kind="${kind}">`;
}

function removedMarkup(change: PassageChange): string {
  return changeMarker(change) + renderStaticNodes([change.node]).markup + "</del>";
}

function renderStaticNodes(
  nodes: readonly Node[],
  comparison?: ComparedPassages,
  expandDetails = false,
  review?: ReviewMarkers,
): StaticDocument {
  const pieces: string[] = [];
  const stack: (Node | string)[] = nodes.toReversed();
  let htmlAttributes = "";
  let bodyAttributes = "";
  let colorScheme = "";
  const placed = new Set<number>();
  function place(node: Node) {
    for (const id of review?.byNode.get(node) ?? []) {
      placed.add(id);
      pieces.push(findingMarker(id));
    }
  }
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    if (typeof node === "string") {
      pieces.push(node);
      continue;
    }
    const marks = changesAtNode(comparison, node);
    for (const removed of marks?.before ?? []) pieces.push(removedMarkup(removed));
    if (marks?.added) {
      pieces.push(changeMarker(marks.added));
      stack.push("</ins>");
    }
    if (tree.isTextNode(node)) {
      if (
        !node.parentNode ||
        !tree.isElementNode(node.parentNode) ||
        node.parentNode.namespaceURI !== parserHtml.NS.SVG
      )
        place(node);
      pieces.push(escape(node.value));
      continue;
    }
    if (!tree.isElementNode(node)) continue;
    const { tagName, attrs, childNodes, namespaceURI } = node;
    if (tagName === "meta" && namespaceURI === parserHtml.NS.HTML) {
      if (
        !colorScheme &&
        attrs.find(({ name }) => name === "name")?.value.toLowerCase() === "color-scheme"
      ) {
        const content = attrs
          .find(({ name }) => name === "content")
          ?.value.trim()
          .toLowerCase()
          .replace(/\s+/g, " ");
        if (
          content &&
          /^(?:only (?:light|dark)|(?:light|dark)(?: only)?|light dark|dark light)$/.test(content)
        ) {
          colorScheme = content;
        }
      }
      continue;
    }
    const svg = namespaceURI === parserHtml.NS.SVG;
    if (tagName === "style" && namespaceURI === parserHtml.NS.HTML) {
      const css = childNodes.map((child) => (tree.isTextNode(child) ? child.value : "")).join("");
      pieces.push(`<template data-sigo-sheet>${escape(css)}</template>`);
      continue;
    }
    const allowed =
      (svg ? SVG_TAGS : HTML_TAGS).has(tagName) && (svg || namespaceURI === parserHtml.NS.HTML);
    const attributes = attrs
      .filter(
        ({ namespace }) => namespace === undefined || namespace === "http://www.w3.org/1999/xlink",
      )
      .map(({ name, value }) =>
        expandDetails && name === "hidden" && !svg
          ? " hidden"
          : safeAttribute(tagName, name, value, svg),
      )
      .join("");
    if (tagName === "html" && namespaceURI === parserHtml.NS.HTML) htmlAttributes = attributes;
    if (tagName === "body" && namespaceURI === parserHtml.NS.HTML) bodyAttributes = attributes;
    if (allowed) {
      if (
        (svg && tagName === "svg") ||
        (!svg &&
          !["td", "th", "tr", "tbody", "thead", "tfoot", "col", "colgroup", "source"].includes(
            tagName,
          ))
      )
        place(node);
      pieces.push(
        `<${tagName}${attributes}${expandDetails && !svg && tagName === "details" ? " open" : ""}>`,
      );
      if (VOID_TAGS.has(tagName)) continue;
      stack.push(`</${tagName}>`);
    }
    if (
      allowed ||
      (namespaceURI === parserHtml.NS.HTML &&
        (tagName === "html" || tagName === "head" || tagName === "body" || tagName === "noscript"))
    ) {
      for (let index = childNodes.length - 1; index >= 0; index -= 1) {
        const child = childNodes[index];
        if (child) stack.push(child);
      }
    }
  }
  if (comparison) for (const change of comparison.trailing) pieces.push(removedMarkup(change));
  if (comparison?.presentationChangeOrder !== undefined) {
    pieces.push(
      `<ins data-sigo-change="${comparison.presentationChangeOrder}" data-sigo-change-kind="modified">Page styling changed</ins>`,
    );
  }
  const unplaced = [...(review?.ids ?? [])].filter((id) => !placed.has(id));
  if (unplaced.length)
    pieces.unshift(
      `<aside aria-label="Other findings">${unplaced.map(findingMarker).join(" ")}</aside>`,
    );
  return { markup: pieces.join(""), htmlAttributes, bodyAttributes, colorScheme };
}

export interface ExplainerComparisonColors {
  added: string;
  removed: string;
}

export function comparedExplainerDocument(
  earlier: string,
  later: string,
  colors: ExplainerComparisonColors,
  overlay = false,
): { source: string; added: number; removed: number } {
  const passages = comparePassages(earlier, later);
  return {
    source: readerDocument(
      renderStaticNodes(passages.document.childNodes, passages),
      0,
      colors,
      undefined,
      overlay ? "overlay" : "reader",
    ),
    added: passages.additionCount,
    removed: passages.removalCount,
  };
}

/** Builds a static preview using allowlisted markup and the trusted reader bridge. */
export function staticExplainerDocument(
  html: string,
  y: number,
  match?: string,
  mobile = false,
  overlay = false,
): string {
  return readerDocument(
    renderStaticNodes(parse(html, { scriptingEnabled: false }).childNodes),
    y,
    undefined,
    match,
    mobile ? "mobile" : overlay ? "overlay" : "reader",
  );
}

export function publicReviewDocument(
  document: DefaultTreeAdapterTypes.Document,
  markers: ReviewMarkers,
): string {
  return readerDocument(
    renderStaticNodes(document.childNodes, undefined, true, markers),
    0,
    undefined,
    undefined,
    "review",
  );
}

export function publicReviewComparison(
  earlier: string,
  later: string,
): { html: string; added: number; removed: number; modified: number } {
  const passages = comparePassages(earlier, later, true);
  return {
    html: readerDocument(
      renderStaticNodes(passages.document.childNodes, passages, true),
      0,
      undefined,
      undefined,
      "review",
    ),
    added: passages.additionCount,
    removed: passages.removalCount,
    modified: passages.modificationCount,
  };
}

export function publicExplainerDocument(html: string): string {
  const nodes = parse(html, { scriptingEnabled: false }).childNodes;
  return readerDocument(renderStaticNodes(nodes, undefined, true), 0);
}

function readerDocument(
  { markup, htmlAttributes, bodyAttributes, colorScheme }: StaticDocument,
  y: number,
  colors?: ExplainerComparisonColors,
  match?: string,
  mode: "reader" | "review" | "mobile" | "overlay" = "reader",
): string {
  const [script, hash] =
    mode === "mobile"
      ? [MOBILE_EXPLAINER_READER_BRIDGE, MOBILE_EXPLAINER_READER_HASH]
      : mode === "review"
        ? [PUBLIC_REVIEW_BRIDGE, PUBLIC_REVIEW_BRIDGE_HASH]
        : mode === "overlay"
          ? [EXPLAINER_OVERLAY_BRIDGE, EXPLAINER_OVERLAY_HASH]
          : [EXPLAINER_READER_BRIDGE, EXPLAINER_READER_HASH];
  const policy = [
    "default-src 'none'",
    `script-src '${hash}'`,
    "img-src data:",
    "font-src data:",
    "media-src data:",
    "form-action 'none'",
    "base-uri 'none'",
    "connect-src 'none'",
    "frame-src 'none'",
  ].join("; ");
  const position = Number.isFinite(y) ? Math.max(0, Math.round(y)) : 0;
  const colorSchemeMeta = colorScheme
    ? `<meta name="color-scheme"${attr("content", colorScheme)}>`
    : "";
  const searchMeta = match ? `<meta name="sigo-search-match"${attr("content", match)}>` : "";
  const diffMeta = colors
    ? `<meta name="sigo-diff-added"${attr("content", colors.added)}><meta name="sigo-diff-removed"${attr("content", colors.removed)}>`
    : "";
  return `<!doctype html><html${htmlAttributes}><head><meta charset="utf-8">${colorSchemeMeta}${diffMeta}${searchMeta}<meta http-equiv="Content-Security-Policy" content="${policy}"><meta http-equiv="x-dns-prefetch-control" content="off"><meta name="sigo-position" content="${position}"></head><body${bodyAttributes}>${markup}<script>${script}</script></body></html>`;
}
