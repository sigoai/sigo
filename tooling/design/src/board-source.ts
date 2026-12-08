import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { tokTypes, tokenizer } from "acorn";
import { parse, type DefaultTreeAdapterTypes } from "parse5";

import { DESIGN_DIR } from "./boards.ts";

export type Element = DefaultTreeAdapterTypes.Element;
export type ChildNode = DefaultTreeAdapterTypes.ChildNode;
export type TextNode = DefaultTreeAdapterTypes.TextNode;

/** A source snippet with its starting line number: the `<style>` body, string literals in scripts, or attribute values. */
export type Snippet = { text: string; line: number };

/** Parsed board source. A board is a template for the canvas runtime (Claude Design): an `<x-dc>` template plus a `text/x-dc` script. */
export type BoardSource = {
  html: string;
  /** `sha256:` + the first 16 hex digits of the source bytes' sha256; exports use it to detect staleness. */
  hash: string;
  /** Template root nodes inside `<x-dc>`, except `<helmet>`. */
  template: ChildNode[];
  /** `<style>` body (including the one inside `<helmet>`). */
  styles: Snippet[];
  /** String and template-string fragments in inline scripts, in order of appearance. */
  scriptStrings: Snippet[];
  /** All elements, in document order. */
  elements: Element[];
};

export function hashSource(content: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(content).digest("hex").slice(0, 16)}`;
}

export function isElement(node: ChildNode): node is Element {
  return "tagName" in node;
}

export function isText(node: ChildNode): node is TextNode {
  return node.nodeName === "#text";
}

export function attr(element: Element, name: string): string | undefined {
  return element.attrs.find((attribute) => attribute.name === name)?.value;
}

/** Line where an attribute value starts; parse5 only gives the attribute's start line, so the caller adds newlines inside the value. */
export function attrLine(element: Element, name: string): number {
  return (
    element.sourceCodeLocation?.attrs?.[name]?.startLine ??
    element.sourceCodeLocation?.startLine ??
    1
  );
}

export function childrenOf(node: ChildNode): ChildNode[] {
  if (!isElement(node)) return [];
  // Children of a `<template>` hang off its `content`.
  return "content" in node && node.content ? node.content.childNodes : node.childNodes;
}

function walk(nodes: ChildNode[], visit: (element: Element) => void) {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    visit(node);
    walk(childrenOf(node), visit);
  }
}

function textOf(element: Element): Snippet {
  const text = element.childNodes
    .filter(isText)
    .map((node) => node.value)
    .join("");
  const line = element.childNodes[0]?.sourceCodeLocation?.startLine ?? attrLine(element, "");
  return { text, line };
}

/** String literals and template-string fragments in the script; returns empty when the script cannot be parsed, and the other checks still report the rest. */
function scriptStrings(script: Snippet): Snippet[] {
  const strings: Snippet[] = [];
  try {
    for (const token of tokenizer(script.text, { ecmaVersion: "latest", locations: true })) {
      if (token.type !== tokTypes.string && token.type !== tokTypes.template) continue;
      // acorn's type declarations do not declare Token.value; the values of strings and template fragments are the decoded text.
      const value: unknown = Reflect.get(token, "value");
      if (typeof value !== "string" || value === "") continue;
      strings.push({ text: value, line: script.line + (token.loc?.start.line ?? 1) - 1 });
    }
  } catch {
    // If the script has a syntax error the canvas cannot run either; it is not reported again here, we just stop extracting strings.
  }
  return strings;
}

export function parseBoard(html: string): BoardSource {
  const document = parse(html, { sourceCodeLocationInfo: true });
  const elements: Element[] = [];
  walk(document.childNodes, (element) => elements.push(element));
  const xdc = elements.find((element) => element.tagName === "x-dc");
  const template = (xdc ? childrenOf(xdc) : []).filter(
    (node) => !(isElement(node) && node.tagName === "helmet"),
  );
  const styles = elements.filter((element) => element.tagName === "style").map(textOf);
  const scripts = elements
    .filter((element) => element.tagName === "script" && attr(element, "src") === undefined)
    .map(textOf);
  return {
    html,
    hash: hashSource(html),
    template,
    styles,
    scriptStrings: scripts.flatMap(scriptStrings),
    elements,
  };
}

export function readBoardSource(root: string, file: string): BoardSource {
  return parseBoard(readFileSync(join(root, DESIGN_DIR, file), "utf8"));
}
