import { TokenType, tokenize } from "@csstools/css-tokenizer";
import { defaultTreeAdapter as tree, parse, type DefaultTreeAdapterTypes } from "parse5";

type Element = DefaultTreeAdapterTypes.Element;

const RESOURCE_ATTRIBUTES = new Set([
  "background",
  "cite",
  "classid",
  "code",
  "codebase",
  "data",
  "icon",
  "longdesc",
  "manifest",
  "poster",
  "profile",
  "src",
  "usemap",
]);
const CSS_ATTRIBUTES = new Set([
  "style",
  "fill",
  "stroke",
  "filter",
  "clip-path",
  "mask",
  "cursor",
  "marker",
  "marker-start",
  "marker-mid",
  "marker-end",
]);
const CSS_URL_FUNCTIONS = new Set(["url", "src", "image", "image-set", "-webkit-image-set"]);

function isExternal(value: string): boolean {
  const url = value.trim();
  return url !== "" && !/^(?:#|data:)/i.test(url);
}

function externalCssResource(css: string): string | undefined {
  if (!css) return undefined;
  let importing = false;
  const functions: string[] = [];
  for (const token of tokenize({ css })) {
    switch (token[0]) {
      case TokenType.AtKeyword:
        importing = token[4].value.toLowerCase() === "import";
        break;
      case TokenType.Function:
        functions.push(token[4].value.toLowerCase());
        break;
      case TokenType.OpenParen:
        functions.push("");
        break;
      case TokenType.CloseParen:
        functions.pop();
        break;
      case TokenType.OpenCurly:
      case TokenType.Semicolon:
        importing = false;
        break;
      case TokenType.URL:
        if (isExternal(token[4].value)) return token[4].value;
        break;
      case TokenType.String:
        if (
          (importing || CSS_URL_FUNCTIONS.has(functions.at(-1) ?? "")) &&
          isExternal(token[4].value)
        )
          return token[4].value;
        break;
    }
  }
}

function externalImageCandidate(input: string): string | undefined {
  // Srcset URLs end at ASCII whitespace, with trailing commas acting as candidate separators.
  // Embedded data URLs carry their own commas, so splitting the attribute on commas would corrupt them.
  let rest = input;
  while (rest) {
    rest = rest.replace(/^[,\t\n\f\r ]+/, "");
    const match = /^[^\t\n\f\r ]+/.exec(rest);
    if (!match) break;
    const candidate = match[0].replace(/,+$/, "");
    if (isExternal(candidate)) return candidate;
    rest = rest.slice(match[0].length);
    if (candidate.length < match[0].length) continue;
    const comma = rest.indexOf(",");
    rest = comma === -1 ? "" : rest.slice(comma + 1);
  }
}

function externalElementResource(element: Element): string | undefined {
  const tag = element.tagName.toLowerCase();
  for (const { name, value } of element.attrs) {
    if (name === "srcset" || name === "imagesrcset") {
      const candidate = externalImageCandidate(value);
      if (candidate) return candidate;
    }
    if (
      (RESOURCE_ATTRIBUTES.has(name) || (name === "href" && tag !== "a" && tag !== "area")) &&
      isExternal(value)
    )
      return value;
    if (CSS_ATTRIBUTES.has(name)) {
      const css = externalCssResource(value);
      if (css) return css;
    }
  }
  if (tag === "style") {
    const css = element.childNodes
      .map((node) => (tree.isTextNode(node) ? node.value : ""))
      .join("");
    return externalCssResource(css);
  }
}

function isTemplate(node: Element): node is DefaultTreeAdapterTypes.Template {
  return node.tagName === "template" && "content" in node;
}

export function externalExplainerResource(html: string): string | undefined {
  const remaining: DefaultTreeAdapterTypes.ChildNode[] = [];
  const doc = parse(html, { scriptingEnabled: false });
  for (const node of doc.childNodes) remaining.push(node);
  while (remaining.length) {
    const node = remaining.pop();
    if (!node || !tree.isElementNode(node)) continue;
    const resource = externalElementResource(node);
    if (resource) return resource;
    const children = isTemplate(node) ? tree.getTemplateContent(node).childNodes : node.childNodes;
    for (const child of children) remaining.push(child);
  }
}
