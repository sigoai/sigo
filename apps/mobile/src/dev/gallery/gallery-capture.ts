// Capture link protocol for design conformance. Paired protocol definition: tooling/design/src/simulator-source.ts
// (the tooling side, which relaunches the app with the link); change both together.
// `sigo://dev/gallery/capture` shows the blank capture screen; with `component`, `state` (space-separated axis=value pairs
// of the board state), `scheme` and optional `width` (points) it shows the one Gallery state that matches the board state.

export const GALLERY_CAPTURE_LINK = "sigo://dev/gallery/capture";
/** iOS launch argument (`-SigoGalleryCapture <link>`) the conformance tooling passes the capture link in. */
export const GALLERY_CAPTURE_SETTING = "SigoGalleryCapture";

export type CaptureScheme = "dark" | "light";

export type CaptureRequest =
  | { readonly kind: "blank" }
  | {
      readonly kind: "state";
      readonly component: string;
      readonly state: string;
      readonly scheme: CaptureScheme;
      readonly width: number | undefined;
    };

/** Decodes one query component; undefined for a malformed percent escape (decodeURIComponent throws URIError). */
function decode(part: string): string | undefined {
  try {
    return decodeURIComponent(part.replaceAll("+", " "));
  } catch (error) {
    if (error instanceof URIError) return undefined;
    throw error;
  }
}

/**
 * Decodes a query string by hand: React Native's URLSearchParams does not implement `get`. Undefined when any component is
 * malformed, so a bad link is ignored rather than crashing the screen that reads it.
 */
function queryParams(query: string): Map<string, string> | undefined {
  const params = new Map<string, string>();
  for (const pair of query.split("&").filter(Boolean)) {
    const separator = pair.indexOf("=");
    const key = decode(separator === -1 ? pair : pair.slice(0, separator));
    const value = separator === -1 ? "" : decode(pair.slice(separator + 1));
    if (key === undefined || value === undefined) return undefined;
    params.set(key, value);
  }
  return params;
}

export function parseCaptureLink(url: string | null | undefined): CaptureRequest | undefined {
  if (url === null || url === undefined) return undefined;
  const [path = "", query = ""] = url.split("?", 2);
  if (path !== GALLERY_CAPTURE_LINK) return undefined;
  const params = queryParams(query);
  if (params === undefined) return undefined;
  const component = params.get("component");
  if (component === undefined || component === "") return { kind: "blank" };
  const width = Number(params.get("width"));
  return {
    kind: "state",
    component,
    state: params.get("state") ?? "",
    scheme: params.get("scheme") === "light" ? "light" : "dark",
    width: params.has("width") && Number.isFinite(width) && width > 0 ? width : undefined,
  };
}

/** `axis=value` pairs of a label or state code; commas and parentheses separate like spaces, a bare word means `word=true`. */
function labelPairs(code: string): [string, string][] {
  return code
    .split(/[\s,()]+/)
    .filter(Boolean)
    .map((token): [string, string] => {
      const separator = token.indexOf("=");
      return separator === -1
        ? [token, "true"]
        : [token.slice(0, separator), token.slice(separator + 1)];
    });
}

/**
 * The Gallery state label that shows the board state, by the same rule as the Web Gallery matcher
 * (`matchGalleryState` in tooling/design/src/gallery-source.ts): every pair the label names for an axis of the board state
 * must agree, at least one must, and the label agreeing on the most axes wins, the first on a tie.
 */
export function matchGalleryLabel(labels: readonly string[], state: string): string | undefined {
  const expected = new Map(labelPairs(state));
  let best: { label: string; score: number } | undefined;
  for (const label of labels) {
    let score = 0;
    let contradicts = false;
    for (const [axis, value] of labelPairs(label)) {
      const wanted = expected.get(axis);
      if (wanted === undefined) continue;
      if (wanted === value) score += 1;
      else contradicts = true;
    }
    if (contradicts || score === 0) continue;
    if (best === undefined || score > best.score) best = { label, score };
  }
  return best?.label;
}
