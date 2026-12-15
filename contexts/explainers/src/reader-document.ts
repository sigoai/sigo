import {
  defaultTreeAdapter as tree,
  html as parserHtml,
  parse,
  type DefaultTreeAdapterTypes,
} from "parse5";

import { EXPLAINER_READER_BRIDGE, EXPLAINER_READER_HASH } from "./reader-bridge.ts";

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
}

function renderStaticNodes(nodes: readonly Node[]): StaticDocument | undefined {
  const pieces: string[] = [];
  const stack: (Node | string)[] = nodes.toReversed();
  let htmlAttributes = "";
  let bodyAttributes = "";
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    if (typeof node === "string") {
      pieces.push(node);
      continue;
    }
    if (tree.isTextNode(node)) {
      pieces.push(escape(node.value));
      continue;
    }
    if (!tree.isElementNode(node)) continue;
    const { tagName, attrs, childNodes, namespaceURI } = node;
    const svg = namespaceURI === parserHtml.NS.SVG;
    if (
      tagName === "script" ||
      attrs.some(
        ({ name, value }) =>
          name.toLowerCase().startsWith("on") ||
          ((name === "href" || name === "src") && /^\s*javascript:/i.test(value)),
      )
    )
      return undefined;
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
      .map(({ name, value }) => safeAttribute(tagName, name, value, svg))
      .join("");
    if (tagName === "html" && namespaceURI === parserHtml.NS.HTML) htmlAttributes = attributes;
    if (tagName === "body" && namespaceURI === parserHtml.NS.HTML) bodyAttributes = attributes;
    if (allowed) {
      pieces.push(`<${tagName}${attributes}>`);
      if (VOID_TAGS.has(tagName)) continue;
      stack.push(`</${tagName}>`);
    }
    if (allowed || tagName === "html" || tagName === "head" || tagName === "body") {
      for (let index = childNodes.length - 1; index >= 0; index -= 1) {
        const child = childNodes[index];
        if (child) stack.push(child);
      }
    }
  }
  return { markup: pieces.join(""), htmlAttributes, bodyAttributes };
}

/** Builds the static reader from an allowlist. Script-bearing documents require a separate runtime. */
export function staticExplainerDocument(html: string, y: number): string | undefined {
  const document = renderStaticNodes(parse(html, { scriptingEnabled: false }).childNodes);
  if (!document) return undefined;
  const { markup, htmlAttributes, bodyAttributes } = document;
  const policy = [
    "default-src 'none'",
    `script-src '${EXPLAINER_READER_HASH}'`,
    "img-src data:",
    "font-src data:",
    "media-src data:",
    "form-action 'none'",
    "base-uri 'none'",
    "connect-src 'none'",
    "frame-src 'none'",
  ].join("; ");
  const position = Number.isFinite(y) ? Math.max(0, Math.round(y)) : 0;
  return `<!doctype html><html${htmlAttributes}><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta http-equiv="x-dns-prefetch-control" content="off"><meta name="sigo-position" content="${position}"></head><body${bodyAttributes}>${markup}<script>${EXPLAINER_READER_BRIDGE}</script></body></html>`;
}
