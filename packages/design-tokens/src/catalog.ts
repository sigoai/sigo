/**
 * Master semantic token catalog: semantic colors (`COLOR_TOKENS`) and shadows (`ELEVATION`, CSS name `elevation-<name>`).
 * `tokens:check` checks, the token reference Markdown, and the DTCG JSON all enumerate from here.
 */
import type { ModeValues } from "./modes.ts";
import { ELEVATION, ELEVATION_USAGE, elevationTokenName } from "./rules.ts";
import { COLOR_TOKENS, type ColorToken } from "./semantic.ts";

export type TokenKind = "color" | "shadow";

export interface TokenEntry {
  /** CSS variable name (without `--`): `fg-muted`, `elevation-lift`. */
  readonly name: string;
  readonly kind: TokenKind;
  readonly usage: string;
  /** When not to use (English, same language as usage). */
  readonly avoid: string;
  readonly values: ModeValues;
}

/**
 * Tokens not referenced by shells, UI component libraries, or boards, kept intentionally for now; key is CSS name, value explains why it is retained.
 * The dangling-token check allows tokens listed here; once referenced, the reason is stale and the check requires removing it.
 */
export const RETAINED_TOKENS: Readonly<Record<string, string>> = {
  "line-presence-3":
    "Third presence color (decision 0077); boards draw at most two remote people today, and live editors assign colors in join order.",
  "line-presence-4":
    "Fourth presence color (decision 0077); boards draw at most two remote people today, and live editors assign colors in join order.",
  "line-card":
    "页面级卡片外沿 1px ring 规格（web 深色透明）；当前卡片外沿由 elevation-rest 承担，设置页分组卡片对齐画板时再定取舍。",
  "elevation-card-hover":
    "卡片悬停阴影规格（web 浅色有值、深色 none）；可点卡片的悬停态尚未落地，删掉会让 web 阴影档缺口。",
};

/**
 * Tokens deprecated on Web (marked deprecated in foundations): values remain for mobile and legacy code, while new web / desktop shell code should use `replacement`.
 * `tokens:check` enforces via `docs/design/deprecated-token-references.baseline.json` that legacy counts can only decrease.
 */
export const DEPRECATED_WEB_TOKENS: Readonly<
  Record<string, { readonly replacement: string; readonly reason: string }>
> = {
  "surface-canvas": {
    replacement: "surface-ground",
    reason: "决策 0021：页面不再有单独的底色，并入 surface-ground",
  },
  "surface-sidebar": {
    replacement: "surface-ground",
    reason: "决策 0021：侧栏不再有自己的底色，直接放在 surface-ground 上",
  },
};

const ELEVATION_AVOID: Readonly<Record<keyof typeof ELEVATION, string>> = {
  overlay: "Not for dialogs or sheets; use elevation-modal.",
  modal: "Not for menus, popovers or toasts; use elevation-overlay.",
  "card-hover": "Not for focus or selection; it only answers pointer hover.",
  lift: "Not for pane cards or segment thumbs (no shadow, decisions 0059 / 0138).",
  rest: "Not for pane cards (no outline, decision 0138), floating notices or popovers (use elevation-lift); segment thumbs take no shadow.",
  sidebar: "Not for pane cards or the main area; only for panels floating inside the window.",
  floating: "Not for in-flow cards or sheets; only for glass floating over content.",
};

/** Default "when not to use" note by category prefix; easily confused tokens specify `ColorToken.avoid`. */
function defaultAvoid(name: string): string {
  const onFill = /^fg-on-(.+)$/.exec(name);
  if (onFill) return `Not on any fill other than ${onFill[1]}.`;
  if (name === "fg" || name.startsWith("fg-")) return "Not for fills, borders or dividers.";
  if (name.startsWith("surface-"))
    return "Not for text, borders or small fills; pick the surface of the layer you are on.";
  if (name === "line" || name.startsWith("line-")) return "Not for text or area fills.";
  if (name.startsWith("fill-")) return "Not for text or borders.";
  if (name.startsWith("status-")) return "Not for links, focus, selection or decoration.";
  if (name.startsWith("tile-")) return "Not outside Space and Workspace initial squares.";
  if (name.startsWith("accent")) return "Not for agent status.";
  if (name === "danger") return "Not for emphasis that is not destructive or an error.";
  if (name.startsWith("syntax-"))
    return "Only for syntax-highlighted code tokens; not for UI copy, status, or decoration.";
  return "—";
}

function colorEntry(name: string, token: ColorToken): TokenEntry {
  return {
    name,
    kind: "color",
    usage: token.usage,
    avoid: token.avoid ?? defaultAvoid(name),
    values: token.values,
  };
}

/** In declaration order: semantic colors first, shadows second. */
export function tokenCatalog(
  colors: Readonly<Record<string, ColorToken>> = COLOR_TOKENS,
): readonly TokenEntry[] {
  const shadowEntries = (Object.keys(ELEVATION) as Array<keyof typeof ELEVATION>).map(
    (name): TokenEntry => ({
      name: elevationTokenName(name),
      kind: "shadow",
      usage: ELEVATION_USAGE[name],
      avoid: ELEVATION_AVOID[name],
      values: ELEVATION[name],
    }),
  );
  return [
    ...Object.entries(colors).map(([name, token]) => colorEntry(name, token)),
    ...shadowEntries,
  ];
}
