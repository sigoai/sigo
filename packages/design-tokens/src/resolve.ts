/**
 * Resolve semantic color tokens to sRGB for a given mode, used by the contrast and surface-ladder gates.
 * `var(--x)` re-resolves in the same mode. Reads `COLOR_TOKENS` by default; unit tests for gates can pass a synthetic table.
 */
import { parseColor, type Rgba } from "./color.ts";
import { resolveTokenValue, type Mode } from "./modes.ts";
import { COLOR_TOKENS, type ColorToken } from "./semantic.ts";

/** Color token lookup table keyed by name. */
export type ColorTokenTable = Readonly<Record<string, ColorToken>>;

const DEFAULT_TABLE: ColorTokenTable = COLOR_TOKENS;

function tokenOf(name: string, table: ColorTokenTable): ColorToken {
  const token = table[name];
  if (!token) throw new Error(`未知 token：${name}`);
  return token;
}

/** Literal value of the token in this mode; absent returns undefined. */
export function tokenLiteral(
  name: string,
  mode: Mode,
  table: ColorTokenTable = DEFAULT_TABLE,
): string | undefined {
  return resolveTokenValue(tokenOf(name, table).values[mode]);
}

/** Resolved color of the token in this mode; returns undefined if absent (or if its reference chain hits an absent token). */
export function tokenColor(
  name: string,
  mode: Mode,
  table: ColorTokenTable = DEFAULT_TABLE,
): Rgba | undefined {
  try {
    return parseColor(tokenLiteral(name, mode, table) ?? missing(), (ref: string) => {
      const value = tokenLiteral(ref, mode, table);
      if (value === undefined) throw new AbsentRef(ref);
      return value;
    });
  } catch (error) {
    if (error instanceof AbsentRef) return undefined;
    throw error;
  }
}

function missing(): never {
  throw new AbsentRef("token");
}

class AbsentRef extends Error {
  constructor(name: string) {
    super(`引用了该 mode 下 absent 的 token：${name}`);
  }
}
