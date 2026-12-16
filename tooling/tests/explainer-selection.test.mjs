// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { captureAnchor, resolveAnchor } from "../../contexts/explainers/src/selection-anchor.ts";

function elementPath(element) {
  if (element.localName === "body") return "";
  const { parentElement, localName } = element;
  const siblings = Array.from(parentElement.children).filter(
    (child) => child.localName === localName,
  );
  return `${elementPath(parentElement)}/${localName}[${siblings.indexOf(element) + 1}]`;
}

// This fixture adapter supplies the visible text scopes and diagram parts explicitly.
function readPage(html) {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const textScopes = Array.from(body.querySelectorAll("[data-scope]")).map((element) => ({
    kind: "text",
    path: elementPath(element),
    text: element.textContent,
  }));
  const svgParts = Array.from(body.querySelectorAll("svg [data-part]")).map((element) => {
    const svg = element.closest("svg");
    const label =
      element.getAttribute("aria-label") ?? element.querySelector(":scope > title")?.textContent;
    return {
      kind: "svg",
      path: elementPath(element),
      key: label && element.id ? element.id : null,
      quote: label ?? svg.getAttribute("aria-label") ?? "",
      prefix: svg.previousElementSibling?.textContent ?? "",
      suffix: svg.nextElementSibling?.textContent ?? "",
    };
  });
  return [...textScopes, ...svgParts];
}

describe("Explainer selection anchor", () => {
  it("quotes an inline selection and finds it at the same location in unchanged content", () => {
    const page = readPage(
      "<main><p data-scope>Start <strong>storage bound</strong> here.</p></main>",
    );
    const path = "/main[1]/p[1]";
    const anchor = captureAnchor(page, { kind: "text", path, start: 6, end: 19 });

    expect(anchor).toMatchObject({
      path,
      quote: "storage bound",
      prefix: "Start ",
      suffix: " here.",
    });
    expect(resolveAnchor(anchor, page)).toEqual({
      status: "same",
      location: { kind: "text", path, start: 6, end: 19 },
    });
  });
});

it("finds the same labeled SVG part after its geometry and location change", () => {
  const original = readPage(
    `<figure><h2>Storage layout</h2><svg><rect data-part id="cache" aria-label="Cache" width="40"/></svg><figcaption>Write path</figcaption></figure>`,
  );
  const revised = readPage(
    `<article><figure><h2>Storage layout</h2><svg><g><path data-part id="cache" aria-label="Cache" d="M0 0 L90 0 L0 45 Z"/></g></svg><figcaption>Write path</figcaption></figure></article>`,
  );
  const anchor = captureAnchor(original, { kind: "svg", path: "/figure[1]/svg[1]/rect[1]" });

  expect(anchor).toMatchObject({
    path: "/figure[1]/svg[1]/rect[1]",
    quote: "Cache",
    prefix: "Storage layout",
    suffix: "Write path",
  });
  expect(resolveAnchor(anchor, revised)).toEqual({
    status: "moved",
    location: { kind: "svg", path: "/article[1]/figure[1]/svg[1]/g[1]/path[1]" },
  });
});

function markedRange(html) {
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const marker = body.querySelector("mark");
  const scope = marker.closest("[data-scope]");
  const range = marker.ownerDocument.createRange();
  range.selectNodeContents(scope);
  range.setEndBefore(marker);
  const start = range.toString().length;
  return {
    kind: "text",
    path: elementPath(scope),
    start,
    end: start + marker.textContent.length,
  };
}

const markedParagraph = "<p data-scope>Writes go to <mark>the cache</mark> first.</p>";
const unmarkedParagraph = "<p data-scope>Writes go to the cache first.</p>";

const textCases = [
  {
    name: "follows a paragraph moved away from its old location",
    original: `<main>${markedParagraph}</main>`,
    revised: `<main><p data-scope>New introduction.</p>${markedParagraph}</main>`,
    status: "moved",
  },
  {
    name: "keeps its location through a small edit outside the context window",
    original:
      "<p data-scope>Note A: The writer stages every update before flushing to <mark>the cache</mark> first.</p>",
    revised:
      "<p data-scope>Note B: The writer stages every update before flushing to <mark>the cache</mark> first.</p>",
    status: "same",
  },
  {
    name: "falls back to the original quote after the selected words are rewritten",
    original: markedParagraph,
    revised: "<p data-scope>Writes go to the write cache first.</p>",
    status: "missing",
  },
  {
    name: "falls back after a nearby edit even when the selected words survive",
    original: markedParagraph,
    revised: "<p data-scope>Some writes go to the cache first.</p>",
    status: "missing",
  },
  {
    name: "uses context to distinguish repeated words after the paragraphs trade positions",
    original: `<main>${markedParagraph}<p data-scope>Readers skip the cache on a miss.</p></main>`,
    revised: `<main><p data-scope>Readers skip the cache on a miss.</p>${markedParagraph}</main>`,
    status: "moved",
  },
  {
    name: "falls back when equally supported copied text exists at the old path and elsewhere",
    original: markedParagraph,
    revised: unmarkedParagraph.repeat(2),
    status: "missing",
  },
  {
    name: "falls back when only one of two originally indistinguishable copies remains",
    original: markedParagraph + unmarkedParagraph,
    revised: unmarkedParagraph,
    status: "missing",
  },
  {
    name: "falls back after deleting the paragraph even if unrelated text quotes the same words",
    original: `${markedParagraph}<p data-scope>How to clear the cache after a deploy.</p>`,
    revised: "<p data-scope>How to clear the cache after a deploy.</p>",
    status: "missing",
  },
  {
    name: "falls back when the only evidence is an exact quote with no surrounding text",
    original: "<section><p data-scope><mark>Warm cache</mark></p></section>",
    revised: "<aside><p data-scope>Warm cache</p></aside>",
    status: "missing",
    quote: "Warm cache",
  },
  {
    name: "follows identical text through a new layout and different inline markup",
    original: `<aside>${markedParagraph}</aside>`,
    revised:
      "<main><section><div data-scope><b>Writes</b> go to <mark><i>the</i> cache</mark> first.</div></section></main>",
    status: "moved",
  },
  {
    name: "falls back when a new layout breaks the quote across text scopes",
    original: markedParagraph,
    revised: "<main><p data-scope>Writes go to the</p><p data-scope>cache first.</p></main>",
    status: "missing",
  },
  {
    name: "returns the original Chinese and emoji quote at the revised UTF-16 range",
    original: "<section><p data-scope>📦先写入<mark>缓存👩🏽‍💻</mark>，再确认。</p></section>",
    revised: "<main><div data-scope>📦先写入<mark>缓<b>存</b>👩🏽‍💻</mark>，再确认。</div></main>",
    status: "moved",
    quote: "缓存👩🏽‍💻",
  },
];

describe("Explainer text revisions", () => {
  it.each(textCases)("$name", ({ original, revised, status, quote = "the cache" }) => {
    const anchor = captureAnchor(readPage(original), markedRange(original));

    expect(anchor?.quote).toBe(quote);
    expect(resolveAnchor(anchor, readPage(revised))).toEqual(
      status === "missing" ? { status } : { status, location: markedRange(revised) },
    );
  });
});

function diagram(parts) {
  return `<figure><h2>Storage layout</h2><svg aria-label="Cache topology">${parts}</svg><figcaption>Write path</figcaption></figure>`;
}

const cache = '<rect data-part id="cache" aria-label="Cache" width="40"/>';
const originalSvgLocation = { kind: "svg", path: "/figure[1]/svg[1]/rect[1]" };

const svgCases = [
  {
    name: "keeps a unique labeled SVG part in the same location",
    original: diagram(cache),
    revised: diagram(cache),
    quote: "Cache",
    expected: { status: "same", location: originalSvgLocation },
  },
  {
    name: "falls back if a redrawn SVG has lost the authored part identity",
    original: diagram(cache),
    revised: diagram('<path data-part id="new-cache" aria-label="Cache" d="M0 0 L90 0"/>'),
    quote: "Cache",
    expected: { status: "missing" },
  },
  {
    name: "falls back if a redraw duplicates the authored part identity and context",
    original: diagram(cache),
    revised: diagram(cache + cache),
    quote: "Cache",
    expected: { status: "missing" },
  },
  {
    name: "keeps the diagram quote when an unlabeled SVG part cannot be reattached",
    original: diagram('<rect data-part id="cache" width="40"/>'),
    revised: diagram('<path data-part id="cache" d="M0 0 L90 0"/>'),
    quote: "Cache topology",
    expected: { status: "missing" },
  },
];

describe("Explainer SVG revisions", () => {
  it.each(svgCases)("$name", ({ original, revised, quote, expected }) => {
    const anchor = captureAnchor(readPage(original), originalSvgLocation);

    expect(anchor?.quote).toBe(quote);
    expect(resolveAnchor(anchor, readPage(revised))).toEqual(expected);
  });
});
