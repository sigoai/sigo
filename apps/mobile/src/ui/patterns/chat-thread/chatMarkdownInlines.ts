// The words of a reply: bold, code, links. The delimiter rules are those of CommonMark, but Chinese needs no spaces.
import { linkTarget } from "./linkTarget.ts";

export type ChatInline = {
  readonly kind: "text" | "code" | "bold" | "em" | "link";
  readonly text: string;
  readonly href?: string;
  readonly bold?: true;
  readonly italic?: true;
  readonly struck?: true;
};

/** Where `[text][label]` leads. */
export type Definitions = ReadonlyMap<string, string>;
export const NO_DEFINITIONS: Definitions = new Map();

export const DEFINITION =
  /^ {0,3}\[([^\]^][^\]]*)\]:[ \t]*(?:<([^<>]*)>|(\S+))(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t]*$/;

export function readDefinitions(lines: readonly string[]): Definitions {
  const definitions = new Map<string, string>();
  for (const line of lines) {
    const [, label, angled, plain] = DEFINITION.exec(line) ?? [];
    // The first of two wins.
    if (label !== undefined && !definitions.has(labelOf(label)))
      definitions.set(labelOf(label), angled ?? plain ?? "");
  }
  return definitions;
}

interface Span {
  text: string;
  code?: true;
  href?: string | undefined;
  bold?: true;
  italic?: true;
  struck?: true;
  run?: Run;
}

/** A run of `*`, `_` or `~` that no other run has closed yet. */
interface Run {
  readonly mark: string;
  readonly length: number;
  readonly opens: boolean;
  readonly closes: boolean;
  left: number;
}

// The look ahead lets the engine pass a plain character in one step.
const TOKEN =
  /(?=[`\\*_~![\]\n<&h])(?:`+|\\[!-/:-@[-`{-~\n]|\*+|_+|~~+|!?\[|\]|\n[ \t]*|<(?:\/?[A-Za-z][^<>\n]*|!--[^]*?--)>|&(?:#\d{1,7}|#[xX][\dA-Fa-f]{1,6}|[a-z]+);|\bhttps?:\/\/[^\s<>`[\]\u3000-\u9fff\uff00-\uffef]+)/g;
const LINK =
  /\([ \t\n]*(?:<([^<>\n]*)>|((?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*))(?:[ \t\n]+(?:"[^"]*"|'[^']*'|\([^()]*\)))?[ \t\n]*\)/y;
const LABEL = /\[([^[\]]*)\]/y;
/** Tags that only shape text go; `Vec<string>` reads as a tag too and shows as written. */
const SHAPING =
  /^<(?:\/?(?:b|del|details|em|i|ins|kbd|mark|s|small|strong|sub|summary|sup|u)(?:\s+[\w-]+(?:="[^"]*")?)*\s*\/?|!--[^]*)>$/i;
const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
};
const PUNCTUATION = /[\p{P}\p{S}]/u;

const labelOf = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();

function decode(entity: string): string {
  if (entity.charAt(1) !== "#") return ENTITIES[entity.slice(1, -1)] ?? entity;
  const hex = /^&#x/i.test(entity);
  const code = Number.parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
}

/** What the sentence around a bare address owns is not part of it. */
function trimAddress(address: string): string {
  let end = address.length;
  let open = address.split("(").length - address.split(")").length;
  for (; end > 0; end -= 1) {
    const char = address.charAt(end - 1);
    if (char === ")" && open < 0) open += 1;
    else if (!`?!.,:;*_~'"`.includes(char)) break;
  }
  return address.slice(0, end);
}

type Beside = "space" | "letter" | "cjk" | "mark";

/** What stands beside a run. Chinese has no space around bold that ends in its own colon: its marks count as letters. */
function besideOf(char: string): Beside {
  const code = char.charCodeAt(0);
  if ((code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57))
    return "letter";
  if (
    (code >= 0x2e80 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xffef)
  )
    return code === 0x3000 ? "space" : "cjk";
  if (char.trim() === "") return "space";
  return PUNCTUATION.test(char) ? "mark" : "letter";
}

function runOf(text: string, start: number, end: number): Run {
  const mark = text.charAt(start);
  const before = besideOf(text.charAt(start - 1));
  const after = besideOf(text.charAt(end));
  const left = after !== "space" && (after !== "mark" || before !== "letter");
  const right = before !== "space" && (before !== "mark" || after !== "letter");
  const inWord = mark === "_" && left && right;
  const length = end - start;
  return {
    mark,
    length,
    left: length,
    opens: left && (!inWord || before === "mark") && (mark !== "~" || length === 2),
    closes: right && (!inWord || after === "mark") && (mark !== "~" || length === 2),
  };
}

/** CommonMark: runs that could do both pair only when their lengths do not add up to a multiple of three. */
function canPair(opener: Run | undefined, closer: Run): boolean {
  if (opener?.mark !== closer.mark) return false;
  if (!opener.closes && !closer.opens) return true;
  return (
    (opener.length + closer.length) % 3 !== 0 ||
    (opener.length % 3 === 0 && closer.length % 3 === 0)
  );
}

/** Pairs the runs from `from` on, styles what stands between them and turns what is left into text. */
function pairRuns(spans: readonly Span[], from: number): void {
  const openers: number[] = [];
  const floors = new Map<string, number>();
  for (let at = from; at < spans.length; at += 1) {
    const closer = spans[at]?.run;
    if (!closer) continue;
    while (closer.closes && closer.left > 0) {
      const kind = `${closer.mark}${closer.opens}${closer.length % 3}`;
      const floor = floors.get(kind) ?? -1;
      let found = openers.length - 1;
      let first = openers[found] ?? -1;
      while (first > floor && !canPair(spans[first]?.run, closer)) first = openers[--found] ?? -1;
      const opener = spans[first]?.run;
      if (first <= floor || !opener) {
        // Nothing before this pairs with a run of this kind, so the next one need not look there.
        floors.set(kind, at - 1);
        break;
      }
      openers.length = found + 1;
      const used = opener.left >= 2 && closer.left >= 2 ? 2 : 1;
      const style = closer.mark === "~" ? "struck" : used === 2 ? "bold" : "italic";
      for (let one = first + 1; one < at; one += 1) (spans[one] as Span)[style] = true;
      opener.left -= used;
      closer.left -= used;
      if (opener.left === 0) openers.pop();
    }
    if (closer.opens && closer.left > 0) openers.push(at);
  }
  for (let at = from; at < spans.length; at += 1) {
    const span = spans[at];
    if (!span?.run) continue;
    span.text = span.run.mark.repeat(span.run.left);
    delete span.run;
  }
}

export function readInlines(text: string, definitions: Definitions): ChatInline[] {
  TOKEN.lastIndex = 0;
  let match = TOKEN.exec(text);
  if (!match) return text ? [{ kind: "text", text }] : [];

  const spans: Span[] = [];
  const brackets: { readonly at: number; readonly end: number }[] = [];
  let last = 0;
  for (; match; match = TOKEN.exec(text)) {
    const [token] = match;
    const start = match.index;
    if (start > last) spans.push({ text: text.slice(last, start) });
    last = start + token.length;
    switch (token.charAt(0)) {
      case "`": {
        let close = text.indexOf(token, last);
        while (close >= 0 && text.charAt(close + token.length) === "`") {
          while (text.charAt(close) === "`") close += 1;
          close = text.indexOf(token, close);
        }
        if (close < 0) spans.push({ text: token });
        else {
          const code = text.slice(last, close).replaceAll("\n", " ");
          const padded = code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "";
          spans.push({ text: padded ? code.slice(1, -1) : code, code: true });
          last = close + token.length;
        }
        break;
      }
      case "\\":
        spans.push({ text: token.charAt(1) });
        break;
      case "*":
      case "_":
      case "~":
        spans.push({ text: "", run: runOf(text, start, last) });
        break;
      case "!":
      case "[":
        brackets.push({ at: spans.length, end: last });
        spans.push({ text: token });
        break;
      case "]": {
        const opener = brackets.pop();
        const link = opener && readTarget(text, opener.end, start, definitions);
        const mark = opener && spans[opener.at];
        if (!link || !mark) {
          spans.push({ text: token });
          break;
        }
        pairRuns(spans, opener.at + 1);
        const isImage = mark.text === "![";
        mark.text = "";
        const href = isImage ? undefined : linkTarget(link.target);
        if (!isImage) {
          for (let at = opener.at + 1; at < spans.length; at += 1) (spans[at] as Span).href = href;
          // A link holds no other link.
          brackets.length = 0;
        }
        last = link.end;
        break;
      }
      case "<": {
        const address = token.slice(1, -1);
        const isMail = /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(address);
        const href = linkTarget(isMail ? `mailto:${address}` : address);
        if (href) spans.push({ text: address, href });
        else if (/^<br\s*\/?>$/i.test(token)) spans.push({ text: "\n" });
        else if (!SHAPING.test(token)) spans.push({ text: token });
        break;
      }
      case "&":
        spans.push({ text: decode(token) });
        break;
      case "h": {
        const address = trimAddress(token);
        spans.push({ text: address, href: linkTarget(address) });
        last = start + address.length;
        break;
      }
      default:
        // Two spaces or a backslash at the end of a line break it; any other line runs on.
        spans.push({ text: readLineEnd(spans) });
    }
    TOKEN.lastIndex = last;
  }
  if (last < text.length) spans.push({ text: text.slice(last) });
  pairRuns(spans, 0);
  return toInlines(spans);
}

/** Takes the spaces off the end of the line before. */
function readLineEnd(spans: readonly Span[]): string {
  const before = spans.at(-1);
  if (!before || before.code || !before.text.endsWith(" ")) return " ";
  const breaks = before.text.endsWith("  ");
  before.text = before.text.trimEnd();
  return breaks ? "\n" : " ";
}

function readTarget(
  text: string,
  start: number,
  close: number,
  definitions: Definitions,
): { readonly target: string; readonly end: number } | undefined {
  LINK.lastIndex = close + 1;
  const link = LINK.exec(text);
  if (link) return { target: link[1] ?? link[2] ?? "", end: LINK.lastIndex };
  if (definitions.size === 0) return undefined;
  LABEL.lastIndex = close + 1;
  const label = LABEL.exec(text);
  const target = definitions.get(labelOf(label?.[1] || text.slice(start, close)));
  return target === undefined ? undefined : { target, end: label ? LABEL.lastIndex : close + 1 };
}

function toInlines(spans: readonly Span[]): ChatInline[] {
  const inlines: ChatInline[] = [];
  let before: Span | undefined;
  for (const span of spans) {
    if (!span.text) continue;
    const { text, code, href, bold, italic, struck } = span;
    const same =
      before &&
      before.code === code &&
      before.href === href &&
      before.bold === bold &&
      before.italic === italic &&
      before.struck === struck;
    before = span;
    const previous = inlines.at(-1);
    if (same && previous) {
      inlines[inlines.length - 1] = { ...previous, text: previous.text + text };
      continue;
    }
    const kind = href ? "link" : code ? "code" : bold ? "bold" : italic ? "em" : "text";
    inlines.push({
      kind,
      text,
      ...(href && { href }),
      ...(bold && kind === "link" && { bold }),
      ...(italic && (kind === "link" || kind === "bold") && { italic }),
      ...(struck && { struck }),
    });
  }
  return inlines;
}
