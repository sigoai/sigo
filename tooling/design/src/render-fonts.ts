import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

/**
 * Fonts bundled for local board rendering (`tooling/design/fonts`, all SIL OFL 1.1 with their license files alongside).
 *
 * Boards name host fonts (`-apple-system`, `SF Pro Text`, `Menlo`, `Roboto`, ...) and load Inter / JetBrains Mono from Google Fonts.
 * The canvas keeps doing that; only the renderer swaps them: every family name a board uses is declared as an `@font-face`
 * family made of bundled files, so macOS and Linux draw the same glyphs and nothing is fetched from the network.
 *
 * Each alias family is a stack of faces: the primary font (Inter, JetBrains Mono, Roboto, Roboto Mono) is declared last so it
 * wins, and the symbol (Noto Sans Symbols 2, Noto Sans Math) and emoji (Noto Color Emoji) fonts are declared before it with their own unicode-range, so a glyph the primary subset lacks
 * (`⌘`, `❯`, `└`, `👍`) still resolves inside the same family instead of falling through to a host font.
 *
 * Simplified Chinese (Noto Sans SC) is the lowest fallback, so it draws only what no other bundled font has. It is the 20 most
 * common of the slices its npm package is cut into, about 3,500 characters. A rarer one fails the render, which names it: add its slice.
 */
export const FONTS_DIR = fileURLToPath(new URL("../fonts/", import.meta.url));

const ROLES = ["sans", "mono", "roboto", "roboto-mono", "symbols", "math", "emoji", "sc"] as const;
type Role = (typeof ROLES)[number];

const fontsSchema = z.strictObject({
  faces: z.array(
    z.strictObject({
      role: z.enum(ROLES),
      file: z.string().regex(/^[a-z0-9-]+\.woff2$/),
      weight: z.string().regex(/^\d{3}( \d{3})?$/),
      unicodeRange: z.string().min(1),
      source: z.string().min(1),
      license: z.string().regex(/-OFL\.txt$/),
    }),
  ),
});

export type BundledFace = z.infer<typeof fontsSchema>["faces"][number];

/** Host family names each primary role stands in for. Generic keywords (`system-ui`, `monospace`) cannot be redefined. */
export const FONT_ALIASES: Record<Exclude<Role, "symbols" | "math" | "emoji" | "sc">, string[]> = {
  sans: [
    "-apple-system",
    "BlinkMacSystemFont",
    "SF Pro Text",
    "SF Pro Display",
    "SF Pro",
    "Helvetica Neue",
    "Helvetica",
    "Arial",
    "Segoe UI",
    "PingFang SC",
    "Inter",
    "Inter Variable",
  ],
  mono: [
    "JetBrains Mono",
    "JetBrains Mono Variable",
    "SFMono-Regular",
    "SF Mono",
    "Menlo",
    "Monaco",
    "Consolas",
  ],
  roboto: ["Roboto"],
  "roboto-mono": ["Roboto Mono"],
};

/** Lowest priority first: within one alias family the face declared last is tried first. */
const FALLBACK_ORDER: Role[] = ["sc", "emoji", "math", "symbols"];

export function readBundledFaces(dir = FONTS_DIR): BundledFace[] {
  return fontsSchema.parse(JSON.parse(readFileSync(join(dir, "fonts.json"), "utf8"))).faces;
}

/**
 * `@font-face` rules that map every aliased family name to the bundled files, served from `baseUrl`, plus bundled defaults
 * for the places where Chromium would pick a generic host font.
 */
export function bundledFontCss(baseUrl: string, faces = readBundledFaces()): string {
  const rules: string[] = [];
  for (const [role, families] of Object.entries(FONT_ALIASES) as [Role, string[]][]) {
    const stack = [...FALLBACK_ORDER, role].flatMap((part) =>
      faces.filter((face) => face.role === part),
    );
    // Faces with different weight descriptors form separate groups and a request matches only one group, so every face
    // in the stack takes the primary font's weight range; static fallback faces then draw their one weight at any weight.
    const weight = faces.find((face) => face.role === role)?.weight ?? "400";
    for (const family of families) {
      for (const face of stack) {
        rules.push(
          `@font-face{font-family:"${family}";font-style:normal;font-display:block;font-weight:${weight};src:url(${baseUrl}${face.file}) format("woff2");unicode-range:${face.unicodeRange}}`,
        );
      }
    }
  }
  // Chromium's defaults that would otherwise reach a generic host font: the page itself (serif), `code`/`pre`/`kbd` (monospace)
  // and form controls (system-ui). `:where()` keeps specificity at zero, so any font-family a board sets still wins.
  rules.push(
    `html{font-family:"Inter"}`,
    `:where(code,kbd,samp,tt,pre,listing,xmp,plaintext){font-family:"JetBrains Mono"}`,
    `:where(button,input,select,textarea){font-family:"Inter"}`,
  );
  return rules.join("\n");
}
