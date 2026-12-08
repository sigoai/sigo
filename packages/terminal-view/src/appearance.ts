import { z } from "zod";

// Appearance is external input (preference storage, design tokens), explicitly validated before entering the view; types are derived from schemas.
// Colors only accept #rgb / #rrggbb: Ghostty wasm only recognizes these two (plus rgb(), which we do not expose), and silently treats other formats as default color.

/** 16 ANSI color slots in SGR 30-37, 90-97 order; shared by schema, wasm palette, and caller themes. */
export const ANSI_SLOTS = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

export type AnsiSlot = (typeof ANSI_SLOTS)[number];

const BASE_SLOTS = [
  "foreground",
  "background",
  "cursor",
  "cursorAccent",
  "selectionBackground",
  "selectionForeground",
] as const;
type ThemeSlot = (typeof BASE_SLOTS)[number] | AnsiSlot;

// Package has isolatedDeclarations enabled: exported type-referenced schemas require explicit Zod annotations (same pattern as contexts/*/contract.ts).
const color: z.ZodString = z
  .string()
  .regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i, "Color must be #rgb or #rrggbb");

// Keys accept only known slots (unknown keys fail validation), each slot is optional; omitted slots fall back to ghostty-web defaults.
const themeSchema: z.ZodRecord<z.ZodEnum<{ [K in ThemeSlot]: K }> & z.core.$partial, z.ZodString> =
  z.partialRecord(z.enum([...BASE_SLOTS, ...ANSI_SLOTS]), color);

const appearanceSchema: z.ZodObject<
  {
    fontFamily: z.ZodString;
    fontSize: z.ZodNumber;
    cursorStyle: z.ZodEnum<{ block: "block"; bar: "bar"; underline: "underline" }>;
    cursorBlink: z.ZodBoolean;
    theme: typeof themeSchema;
  },
  z.core.$strict
> = z.strictObject({
  fontFamily: z.string().trim().min(1),
  // CSS pixels.
  fontSize: z.number().finite().min(4).max(128),
  cursorStyle: z.enum(["block", "bar", "underline"]),
  cursorBlink: z.boolean(),
  theme: themeSchema,
});

type AppearanceShape = typeof appearanceSchema.shape;
const updateSchema: z.ZodObject<
  { [K in keyof AppearanceShape]: z.ZodOptional<AppearanceShape[K]> },
  z.core.$strict
> = appearanceSchema.partial();

/** Terminal color theme. */
export type TerminalTheme = Readonly<z.infer<typeof themeSchema>>;
export type CursorStyle = TerminalAppearance["cursorStyle"];
export type TerminalAppearance = Readonly<z.infer<typeof appearanceSchema>>;
/** Partial update: changes only the provided fields (explicit undefined counts as omitted); `theme` replaces wholesale. */
export type TerminalAppearanceUpdate = Readonly<z.infer<typeof updateSchema>>;

export const DEFAULT_APPEARANCE: TerminalAppearance = {
  fontFamily: "monospace",
  fontSize: 15,
  cursorStyle: "block",
  cursorBlink: false,
  theme: {},
};

/** Thrown when appearance input is invalid; `issues` lists Zod field paths and reasons so callers can locate bad preference values. */
export class InvalidTerminalAppearance extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(`Invalid terminal appearance: ${issues.join("; ")}`);
    this.name = "InvalidTerminalAppearance";
    this.issues = issues;
  }
}

/** Validate a partial update and merge it onto the current appearance; omitted fields keep `base` values. */
export function applyAppearanceUpdate(
  base: TerminalAppearance,
  input: unknown,
): TerminalAppearance {
  const result = updateSchema.safeParse(input);
  if (!result.success) {
    throw new InvalidTerminalAppearance(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }
  const update = result.data;
  return {
    fontFamily: update.fontFamily ?? base.fontFamily,
    fontSize: update.fontSize ?? base.fontSize,
    cursorStyle: update.cursorStyle ?? base.cursorStyle,
    cursorBlink: update.cursorBlink ?? base.cursorBlink,
    theme: update.theme ?? base.theme,
  };
}

/** Validate a single terminal color; used when changing a pane's default background with the same rules as theme colors. */
export function parseThemeColor(value: unknown): string {
  const result = color.safeParse(value);
  if (!result.success) {
    throw new InvalidTerminalAppearance(
      result.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }
  return result.data;
}

/** Convert color string to Ghostty wasm terminal config integer (0xRRGGBB, 0 means default). */
export function wasmColor(value: string | undefined): number {
  if (!value) return 0;
  let hex = value.slice(1);
  if (hex.length === 3) hex = hex.replaceAll(/./g, (digit) => digit + digit);
  return Number.parseInt(hex, 16);
}
