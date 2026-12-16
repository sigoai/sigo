import {
  MAX_EXPLAINER_QUOTE_LENGTH,
  type SelectionAnchor,
  type SelectionLocation,
  type SelectionPage,
} from "./selection-contract.ts";

type TextLocation = Extract<SelectionLocation, { kind: "text" }>;
type SvgLocation = Extract<SelectionLocation, { kind: "svg" }>;
type SvgPart = Extract<SelectionPage[number], { kind: "svg" }>;
type QuoteContext = Pick<SelectionAnchor, "quote" | "prefix" | "suffix">;

type Resolution =
  | { readonly status: "same" | "moved"; readonly location: SelectionLocation }
  | { readonly status: "missing" };

const CONTEXT_LENGTH = 32;

// Use UTF-16 offsets so the result can be mapped back to DOM ranges.
function textContext(
  text: string,
  start: number,
  end: number,
): Pick<QuoteContext, "prefix" | "suffix"> {
  return {
    prefix: text.slice(Math.max(0, start - CONTEXT_LENGTH), start).replace(/^[\uDC00-\uDFFF]/u, ""),
    suffix: text.slice(end, end + CONTEXT_LENGTH).replace(/[\uD800-\uDBFF]$/u, ""),
  };
}

function* matchingTextLocations(
  page: readonly SelectionPage[number][],
  { quote, prefix, suffix }: Pick<QuoteContext, "quote" | "prefix" | "suffix">,
): Generator<TextLocation> {
  if (!quote) return;
  for (const scope of page) {
    if (scope.kind !== "text") continue;
    const { path, text } = scope;
    let start = text.indexOf(quote);
    while (start !== -1) {
      const end = start + quote.length;
      const context = textContext(text, start, end);
      if (context.prefix === prefix && context.suffix === suffix) {
        yield { kind: "text", path, start, end };
      }
      start = text.indexOf(quote, start + 1);
    }
  }
}

function* matchingSvgLocations(
  page: readonly SelectionPage[number][],
  anchor: SvgPart,
): Generator<SvgLocation> {
  if (!anchor.key || !anchor.quote.trim()) return;
  for (const part of page) {
    if (
      part.kind === "svg" &&
      part.key === anchor.key &&
      part.quote === anchor.quote &&
      part.prefix === anchor.prefix &&
      part.suffix === anchor.suffix
    ) {
      yield { kind: "svg", path: part.path };
    }
  }
}

function uniqueLocation<T extends SelectionLocation>(matches: Generator<T>): T | undefined {
  const first = matches.next();
  if (first.done || !matches.next().done) return undefined;
  return first.value;
}

export function captureAnchor(
  page: readonly SelectionPage[number][],
  location: SelectionLocation,
): SelectionAnchor | undefined {
  const target = page.find(({ kind, path }) => kind === location.kind && path === location.path);
  if (!target) return undefined;
  if (target.kind === "svg") {
    if (!target.quote.trim() || target.quote.length > MAX_EXPLAINER_QUOTE_LENGTH) return undefined;
    return {
      ...target,
      uniqueAtCapture: uniqueLocation(matchingSvgLocations(page, target)) !== undefined,
    };
  }

  if (location.kind !== "text") return undefined;
  const { start, end } = location;
  if (!Number.isInteger(start) || !Number.isInteger(end)) return undefined;
  if (start < 0 || end <= start || end > target.text.length) return undefined;
  const quote = target.text.slice(start, end);
  if (
    quote.length > MAX_EXPLAINER_QUOTE_LENGTH ||
    quote.trim() === "" ||
    /[\uD800-\uDFFF]/u.test(quote)
  )
    return undefined;

  const reference = { quote, ...textContext(target.text, start, end) };
  return {
    ...location,
    ...reference,
    uniqueAtCapture: uniqueLocation(matchingTextLocations(page, reference)) !== undefined,
  };
}

export function resolveAnchor(
  anchor: SelectionAnchor,
  page: readonly SelectionPage[number][],
): Resolution {
  if (!anchor.uniqueAtCapture) return { status: "missing" };
  if (anchor.kind === "text" && !anchor.prefix.trim() && !anchor.suffix.trim()) {
    return { status: "missing" };
  }

  const location =
    anchor.kind === "text"
      ? uniqueLocation(matchingTextLocations(page, anchor))
      : uniqueLocation(matchingSvgLocations(page, anchor));
  if (!location) return { status: "missing" };

  const same =
    location.path === anchor.path &&
    (anchor.kind !== "text" || (location.kind === "text" && location.start === anchor.start));
  return { status: same ? "same" : "moved", location };
}

/** The immutable source version can display a known occurrence even when relocation is ambiguous. */
export function locateSelectionAnchor(
  anchor: SelectionAnchor,
  page: readonly SelectionPage[number][],
  isSourceVersion: boolean,
): SelectionLocation | undefined {
  if (isSourceVersion) {
    const captured = captureAnchor(page, anchor);
    if (captured?.quote === anchor.quote) {
      return anchor.kind === "text"
        ? { kind: "text", path: anchor.path, start: anchor.start, end: anchor.end }
        : { kind: "svg", path: anchor.path };
    }
  }
  const resolution = resolveAnchor(anchor, page);
  return resolution.status === "missing" ? undefined : resolution.location;
}
