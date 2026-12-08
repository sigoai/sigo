import { LOCAL_FONT_MAX_BYTES } from "./contract.ts";
import type { RendererLocalFont } from "./contract.ts";

// Local fonts (SIGO-184): the renderer's font stack uses Rust for shaping and rasterization and needs font file bytes.
// Chromium's `queryLocalFonts` can read local fonts, but requires the "local-fonts" permission: we only read when
// permission is already granted without prompting; when unavailable (WebKit lacks the API or permission is denied),
// the renderer uses the built-in JetBrains Mono and leaves user-selected local fonts to the browser font stack.
//
// Which fonts to read: all styles of the first family in the CSS font-family list (excluding bundled and generic families),
// plus one Nerd Font icon font (preferring Symbols Nerd Font Mono) as fallback. CJK and emoji fonts can be tens or hundreds
// of MB, so we skip reading them and leave them to the browser font stack.

/** Split a CSS font-family list into normalized family names (unquoted, trimmed, lowercased). */
export function fontFamilies(fontFamily: string): string[] {
  return fontFamily
    .split(",")
    .map((name) =>
      name
        .trim()
        .replace(/^["']|["']$/g, "")
        .toLowerCase(),
    )
    .filter(Boolean);
}

/** Subset of fields used from a `queryLocalFonts` entry. */
export interface LocalFontCandidate {
  readonly family: string;
  readonly style: string;
  readonly postscriptName: string;
  blob(): Promise<Blob>;
}

/** Built-in fonts and generic family names that do not require reading local fonts. */
const BUILTIN_FAMILIES = new Set([
  "jetbrains mono",
  "jetbrains mono variable",
  "monospace",
  "ui-monospace",
  "sans-serif",
  "serif",
  "system-ui",
  "-apple-system",
]);

/** Maximum styles to read per font family (regular, bold, italic, bold italic). */
const STYLES_PER_FAMILY = 4;
/** Total byte limit passed to the renderer module in a single load. */
const TOTAL_MAX_BYTES = 64 * 1024 * 1024;

/** Map style names ("Bold Italic", "SemiBold", "Oblique", ...) to bit flags (1=bold, 2=italic); return undefined for intermediate/thin weights like Light or Thin. */
export function styleBits(style: string): number | undefined {
  const name = style.toLowerCase();
  const italic = /italic|oblique/.test(name) ? 2 : 0;
  if (
    /thin|hairline|extralight|ultralight|light|medium|semibold|demibold|extrabold|ultrabold|black|heavy/.test(
      name,
    )
  ) {
    // Take only regular and bold weights to map 1:1 to terminal bold attributes.
    return undefined;
  }
  return (/bold/.test(name) ? 1 : 0) | italic;
}

/** Pick fonts to read from candidates (pure): four styles of the primary family plus regular style of one Nerd Font fallback. */
export function chooseLocalFonts<T extends LocalFontCandidate>(
  candidates: readonly T[],
  fontFamily: string,
): { readonly font: T; readonly family: string; readonly style: number }[] {
  const chosen: { font: T; family: string; style: number }[] = [];
  const take = (family: string, limit: number) => {
    const seen = new Set<number>();
    for (const font of candidates) {
      if (font.family.toLowerCase() !== family) continue;
      const style = styleBits(font.style);
      if (style === undefined || seen.has(style)) continue;
      seen.add(style);
      chosen.push({ font, family, style });
      if (seen.size >= limit) return;
    }
  };
  const primary = fontFamilies(fontFamily)[0];
  if (primary && !BUILTIN_FAMILIES.has(primary)) take(primary, STYLES_PER_FAMILY);
  const nerd =
    candidates.find((font) => font.family.toLowerCase() === "symbols nerd font mono") ??
    candidates.find((font) => /nerd font/i.test(font.family) && styleBits(font.style) === 0);
  const nerdFamily = nerd?.family.toLowerCase();
  if (nerdFamily && nerdFamily !== primary) take(nerdFamily, 1);
  return chosen;
}

interface LocalFontsWindow {
  queryLocalFonts?: () => Promise<LocalFontCandidate[]>;
}

async function permitted(): Promise<boolean> {
  try {
    const status = await navigator.permissions.query({
      name: "local-fonts" as PermissionName,
    });
    return status.state === "granted";
  } catch {
    // Browsers that do not recognize this permission name are treated as not granted.
    return false;
  }
}

/** Read local font files; return an empty array if the API is missing, permission is not granted, or reading fails (renderer still uses built-in fonts). */
export async function readLocalFonts(fontFamily: string): Promise<RendererLocalFont[]> {
  const query = (window as unknown as LocalFontsWindow).queryLocalFonts;
  if (typeof query !== "function" || !(await permitted())) return [];
  let candidates: LocalFontCandidate[];
  try {
    candidates = await query.call(window);
  } catch {
    // User revoked permission, etc.: treat as no local fonts available.
    return [];
  }
  const out: RendererLocalFont[] = [];
  let total = 0;
  for (const { font, family, style } of chooseLocalFonts(candidates, fontFamily)) {
    try {
      const blob = await font.blob();
      if (
        blob.size === 0 ||
        blob.size > LOCAL_FONT_MAX_BYTES ||
        total + blob.size > TOTAL_MAX_BYTES
      )
        continue;
      total += blob.size;
      out.push({ family, style, data: await blob.arrayBuffer() });
    } catch {
      // Individual font unreadable: skip it and continue with the rest.
    }
  }
  return out;
}
