import {
  defaultTreeAdapter as tree,
  html as parserHtml,
  parse,
  type DefaultTreeAdapterTypes,
} from "parse5";

import { MAX_EXPLAINER_HTML_BYTES } from "./contract.ts";
import type { PublicReviewFinding } from "./public-link-contract.ts";

type Node = DefaultTreeAdapterTypes.ChildNode;
type Kind = PublicReviewFinding["kind"];

const credentials: ReadonlyArray<readonly [Kind, RegExp]> = [
  [
    "private-key",
    /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[^]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g,
  ],
  [
    "access-token",
    /\b(?:sigo_pat_[a-z\d]{36}|gh[pousr]_[\w]{30,255}|github_pat_[\w]{30,255}|glpat-[\w-]{18,255}|xox[baprs]-[\w-]{12,255}|rly_(?:live|test)_[\w-]{16,255}|eyJ[\w-]{5,}\.[\w-]{8,}\.[\w-]{8,}|Bearer\s+[\w./+-]{16,}={0,2})\b/gi,
  ],
  [
    "api-key",
    /\b(?:(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|(?:sk|rk)_(?:live|test)_[\w-]{16,}|sk-[\w-]{20,}|sk_[\w-]{24,})\b/g,
  ],
  ["api-key", /\b(?:api[-_ ]?key|client[-_ ]?secret)\s*["']?\s*[:=]\s*["']?[\w.+/=-]{16,}/gi],
  [
    "access-token",
    /\b(?:access[-_ ]?token|refresh[-_ ]?token)\s*["']?\s*[:=]\s*["']?[\w.+/=-]{16,}/gi,
  ],
];
const warnings: ReadonlyArray<readonly [Kind, RegExp]> = [
  ["email", /\b[\w.+-]+@[a-z\d-]+(?:\.[a-z\d-]+)+\b/gi],
  [
    "internal-host",
    /\b(?:[a-z\d-]+\.)+(?:internal|local|localhost|intranet|corp|lan|svc)\b|\blocalhost\b|\b(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2,3}\b/gi,
  ],
  ["local-path", /(?:\/Users\/|\/home\/|\/private\/|~\/|[A-Z]:\\Users\\)[^\s"'<>]+/g],
  [
    "person-name",
    /\b(?:Mr\.|Ms\.|Mrs\.|Dr\.|By|Author:|Owner:|Contact:)\s+\p{Lu}[\p{L}'-]+\s+\p{Lu}[\p{L}'-]+/gu,
  ],
];
const hiddenStyle = /(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:[;\s!]|$))/i;
const hiddenTags = new Set(["script", "style", "template", "noscript", "head"]);
const maxFindings = 250;

function decoded(value: string): string {
  return value
    .replace(/(?:%[\da-f]{2})+/gi, (encoded) => {
      try {
        return decodeURIComponent(encoded);
      } catch {
        return encoded;
      }
    })
    .replace(/\\(?:u([\da-f]{4})|x([\da-f]{2}))/gi, (_, unicode: string | undefined, hex: string) =>
      String.fromCharCode(Number.parseInt(unicode ?? hex, 16)),
    )
    .replace(
      /&#(?:x([\da-f]{1,6})|(\d{1,7}));?/gi,
      (_, hex: string | undefined, decimal: string) => {
        const code = Number.parseInt(hex ?? decimal, hex === undefined ? 10 : 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      },
    );
}

function hiddenSelectors(html: string): Set<string> {
  const hidden = new Set<string>();
  for (const stylesheet of html.matchAll(/<style\b[^>]*>([^]*?)<\/style\s*>/gi)) {
    for (const rule of (stylesheet[1] ?? "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!hiddenStyle.test(rule[2] ?? "")) continue;
      for (const value of (rule[1] ?? "").split(",")) {
        const selector = value.trim();
        if (/^[.#]?[a-z][\w-]*$/i.test(selector)) hidden.add(selector);
      }
    }
  }
  return hidden;
}

function isHidden(node: DefaultTreeAdapterTypes.Element, selectors: ReadonlySet<string>): boolean {
  return (
    hiddenTags.has(node.tagName) ||
    selectors.has(node.tagName) ||
    node.attrs.some(
      ({ name, value }) =>
        name === "hidden" ||
        (name === "aria-hidden" && value.toLowerCase() === "true") ||
        (name === "style" && hiddenStyle.test(value)) ||
        (name === "id" && selectors.has(`#${value}`)) ||
        (name === "class" && value.split(/\s+/).some((item) => selectors.has(`.${item}`))),
    )
  );
}

const inlineTags = new Set(
  "a abbr b cite code del dfn em i ins kbd mark q s samp small span strong sub sup time u var wbr tspan textPath".split(
    " ",
  ),
);

type TextNode = DefaultTreeAdapterTypes.TextNode;

function* textRuns(
  root: DefaultTreeAdapterTypes.Document,
  selectors: ReadonlySet<string>,
): Generator<TextNode[]> {
  const stack: (Node | null)[] = root.childNodes.toReversed();
  let run: TextNode[] = [];
  while (stack.length) {
    const node = stack.pop();
    if (node === null) {
      if (run.length > 1) yield run;
      run = [];
    } else if (node && tree.isTextNode(node)) {
      if (node.value) run.push(node);
    } else if (node && tree.isElementNode(node) && !isHidden(node, selectors)) {
      if (!inlineTags.has(node.tagName)) {
        if (run.length > 1) yield run;
        run = [];
        stack.push(null);
      }
      for (const child of node.childNodes.toReversed()) stack.push(child);
    }
  }
  if (run.length > 1) yield run;
}

function diagramAnchor(node: Node): Node {
  let anchor = node;
  let parent = tree.isElementNode(node) ? node : node.parentNode;
  while (parent && tree.isElementNode(parent) && parent.namespaceURI === parserHtml.NS.SVG) {
    if (parent.tagName === "svg") anchor = parent;
    parent = parent.parentNode;
  }
  return anchor;
}

function inspectSvgData(value: string): string {
  const data = /^(data:image\/svg\+xml(?:;[^,]*)?),(.*)$/is.exec(value);
  if (!data) return value;
  const source = data[2] ?? "";
  if (source.length > MAX_EXPLAINER_HTML_BYTES) return value;
  const unescaped = decoded(source);
  if (!/;base64$/i.test(data[1] ?? "")) return unescaped;
  try {
    const binary = atob(unescaped);
    return new TextDecoder().decode(
      Uint8Array.from(binary, (character) => character.charCodeAt(0)),
    );
  } catch {
    // Malformed base64 is not rendered as an SVG image.
    return value;
  }
}

interface TextPart {
  node: TextNode;
  normalized: string;
  start: number;
  end: number;
  redactions: [number, number][];
}

function scanTextRun(run: TextNode[], found: (kind: Kind, secret: string, node: TextNode) => void) {
  let offset = 0;
  const parts: TextPart[] = run.map((node) => {
    const normalized = decoded(node.value);
    const start = offset;
    offset += normalized.length;
    return { node, normalized, start, end: offset, redactions: [] };
  });
  const text = parts.map(({ normalized }) => normalized).join("");
  for (const [kind, pattern] of credentials) {
    let first = 0;
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      while ((parts[first]?.end ?? Infinity) <= start) first += 1;
      const part = parts[first];
      if (!part || end <= part.end) continue;
      found(kind, match[0], part.node);
      for (let i = first; i < parts.length; i += 1) {
        const piece = parts[i];
        if (!piece || piece.start >= end) break;
        piece.redactions.push([
          Math.max(0, start - piece.start),
          Math.min(end, piece.end) - piece.start,
        ]);
      }
    }
  }
  for (const { node, normalized, redactions } of parts) {
    if (!redactions.length) continue;
    if (normalized !== node.value) {
      node.value = "[redacted]";
      continue;
    }
    const pieces: string[] = [];
    let cursor = 0;
    for (const [start, end] of redactions.sort(([a], [b]) => a - b)) {
      if (end <= cursor) continue;
      if (start >= cursor) pieces.push(node.value.slice(cursor, start), "[redacted]");
      cursor = end;
    }
    pieces.push(node.value.slice(cursor));
    node.value = pieces.join("");
  }
}

interface PublicScan {
  document: DefaultTreeAdapterTypes.Document;
  title: string;
  byline: string | null;
  findings: PublicReviewFinding[];
  markers: Map<Node, number[]>;
  blocked: boolean;
}

export function checkPublicReview(html: string, title: string, byline: string | null): PublicScan {
  const document = parse(html, { scriptingEnabled: false });
  const selectors = hiddenSelectors(html);
  const findings: PublicReviewFinding[] = [];
  const markers = new Map<Node, number[]>();
  const seen = new Set<string>();
  let blocked = false;
  function finding(
    kind: Kind,
    location: PublicReviewFinding["location"],
    blocking: boolean,
    node?: Node,
    display: string | null = null,
  ) {
    blocked ||= blocking;
    if (findings.length >= (blocking ? maxFindings : maxFindings - 20)) return;
    const id = findings.length + 1;
    findings.push({ id, kind, location, blocking, display });
    if (node) {
      const anchor = diagramAnchor(node);
      const ids = markers.get(anchor);
      if (ids) ids.push(id);
      else markers.set(anchor, [id]);
    }
  }
  function scan(value: string, location: PublicReviewFinding["location"], node?: Node) {
    const normalized = decoded(value);
    let redacted = normalized;
    let matched = false;
    for (const [kind, pattern] of credentials) {
      for (const match of normalized.matchAll(pattern)) {
        const secret = match[0];
        finding(kind, location, true, node);
        seen.add(secret);
        matched = true;
      }
      redacted = redacted.replace(pattern, "[redacted]");
    }
    if (matched) return normalized === value ? redacted : "[redacted]";
    for (const [kind, pattern] of warnings) {
      for (const match of normalized.matchAll(pattern)) {
        finding(kind, location, false, node, location === "source" ? null : match[0].slice(0, 96));
      }
    }
    return value;
  }
  const safeTitle = scan(title, "title");
  const safeByline = byline === null ? null : scan(byline, "byline");
  for (const run of textRuns(document, selectors)) {
    scanTextRun(run, (kind, secret, node) => {
      finding(kind, "page", true, node);
      seen.add(secret);
    });
  }
  const stack = document.childNodes.toReversed().map((node) => ({ node, hidden: false }));
  while (stack.length) {
    const entry = stack.pop();
    if (!entry) break;
    const { node } = entry;
    const marker = entry.hidden ? undefined : node;
    const location = entry.hidden ? "source" : "page";
    if (tree.isTextNode(node)) {
      node.value = scan(node.value, location, marker);
      if (
        entry.hidden &&
        node.value.trim() &&
        node.parentNode &&
        tree.isElementNode(node.parentNode) &&
        !hiddenTags.has(node.parentNode.tagName)
      )
        finding("hidden-text", "source", false);
    } else if (tree.isCommentNode(node)) {
      node.data = scan(node.data, "source");
    } else if (tree.isElementNode(node)) {
      const hidden = entry.hidden || isHidden(node, selectors);
      for (const attribute of node.attrs) {
        const value = attribute.value;
        const inspect = inspectSvgData(value);
        const safe = scan(inspect, hidden ? "source" : "page", hidden ? undefined : marker);
        if (safe !== inspect) attribute.value = inspect === value ? safe : "[redacted]";
      }
      const children = "content" in node ? node.content.childNodes : node.childNodes;
      for (const child of children.toReversed()) stack.push({ node: child, hidden });
    }
  }
  // Parser recovery can discard source tokens, including duplicate attributes.
  for (const [kind, pattern] of credentials) {
    for (const match of decoded(html).matchAll(pattern)) {
      if (!seen.has(match[0])) finding(kind, "source", true);
    }
  }
  return { document, title: safeTitle, byline: safeByline, findings, markers, blocked };
}
