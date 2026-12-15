interface TextScope {
  readonly kind: "text";
  readonly path: string;
  readonly text: string;
}

interface TextLocation {
  readonly kind: "text";
  readonly path: string;
  readonly start: number;
  readonly end: number;
}

interface SvgLocation {
  readonly kind: "svg";
  readonly path: string;
}

interface QuoteContext {
  readonly quote: string;
  readonly prefix: string;
  readonly suffix: string;
}

interface SvgPart extends SvgLocation, QuoteContext {
  readonly key: string | null;
}

type Location = TextLocation | SvgLocation;
type Page = readonly (TextScope | SvgPart)[];
type Anchor = ((TextLocation & QuoteContext) | SvgPart) & { readonly uniqueAtCapture: boolean };

type Resolution =
  | { readonly status: "same" | "moved"; readonly location: Location }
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
  page: Page,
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

function* matchingSvgLocations(page: Page, anchor: SvgPart): Generator<SvgLocation> {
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

function uniqueLocation<T extends Location>(matches: Generator<T>): T | undefined {
  const first = matches.next();
  if (first.done || !matches.next().done) return undefined;
  return first.value;
}

export function captureAnchor(page: Page, location: Location): Anchor | undefined {
  const target = page.find(({ kind, path }) => kind === location.kind && path === location.path);
  if (!target) return undefined;
  if (target.kind === "svg") {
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
  if (quote.trim() === "" || /[\uD800-\uDFFF]/u.test(quote)) return undefined;

  const reference = { quote, ...textContext(target.text, start, end) };
  return {
    ...location,
    ...reference,
    uniqueAtCapture: uniqueLocation(matchingTextLocations(page, reference)) !== undefined,
  };
}

export function resolveAnchor(anchor: Anchor, page: Page): Resolution {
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
