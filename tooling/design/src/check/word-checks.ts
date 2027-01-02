// Checks for docs/design/rules/words-and-marks.md (W1, W9): the words a person reads on a board.
import { attr, childrenOf, isElement, isText, type Element } from "../board-source.ts";
import type { StateRule } from "./state-rule.ts";

/** Names of Sigo's own parts. A person knows computers, terminals and connections, not these. */
const INTERNAL = /\b(?:herdr-core|core|sockets?|daemon|PTY|Relay|HEAD|hc)\b/;

/** Names from boards that were drawn before there was one sample world; docs/design/rules/sample-data.md has the ones to use. */
const RETIRED =
  /\b(?:herdbeat|edgex[\w-]*|leendeMacBook[\w-]*|ziyideMacBook[\w-]*|home-mini|Studio Mac|studio-linux|alex-chen|ABCD-EFGH|(?:advance|move) to done|slowdown triage|lag investigation)\b/;

const MONO = /font-family\s*:[^;]*mono|font\s*:[^;]*mono/i;
const CODE_TAGS = new Set(["pre", "code", "kbd", "samp", "style", "script"]);

/** Text in a terminal or in code is a program's own; `data-content` marks a page or message somebody else wrote. */
function isQuoted(element: Element): boolean {
  return (
    CODE_TAGS.has(element.tagName) ||
    attr(element, "data-content") !== undefined ||
    MONO.test(attr(element, "style") ?? "")
  );
}

/** Text a person reads, in pieces as they stand on the page. */
function piecesOf(element: Element, quoted: boolean, found: string[] = []): string[] {
  if (!quoted && isQuoted(element)) return found;
  for (const child of childrenOf(element)) {
    if (isText(child)) {
      const text = child.value.replaceAll(/\s+/g, " ").trim();
      if (text) found.push(text);
    } else if (isElement(child)) {
      piecesOf(child, quoted, found);
    }
  }
  return found;
}

/** The outermost elements: walking from these visits every text once. */
function roots(elements: Element[]): Element[] {
  const inside = new Set(elements.flatMap((element) => childrenOf(element)));
  return elements.filter((element) => !inside.has(element));
}

/** W1: no internal names. */
const plainWords: StateRule = {
  name: "plain-words",
  relevant: INTERNAL,
  problems: (elements) =>
    roots(elements)
      .flatMap((element) => piecesOf(element, false))
      .flatMap((text) => {
        const word = INTERNAL.exec(text)?.[0];
        return word
          ? [
              `says “${word}” in “${text.slice(0, 80)}”: say what it is to the person (rule W1), or mark text somebody else wrote with data-content`,
            ]
          : [];
      }),
};

/** W9: every board shows the same people, computers and work, in terminals too. */
const sampleData: StateRule = {
  name: "sample-data",
  relevant: RETIRED,
  problems: (elements) =>
    roots(elements)
      .flatMap((element) => piecesOf(element, true))
      .flatMap((text) => {
        const name = RETIRED.exec(text)?.[0];
        return name
          ? [
              `uses “${name}”, which is not in the sample data: take the names from docs/design/rules/sample-data.md (rule W9)`,
            ]
          : [];
      }),
};

export const WORD_RULES: StateRule[] = [plainWords, sampleData];
