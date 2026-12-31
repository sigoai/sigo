/**
 * Semantic layer: semantic tokens x mode. Token name = web CSS variable `--<name>`,
 * and mobile's camelCase key is mechanically projected by the generator.
 *
 * Semantic names describe purpose only, with no platform name; platform differences live only in mode values (web / ios / android x dark / light).
 * Values come from the three board families in `docs/design`; see `primitives.ts`.
 *
 * Naming rule: name = category prefix + role [+ variant], shared across web, mobile, and boards.
 * - `surface-*`: surfaces carrying content (canvas, ground, card, modal, popover, terminal, glass ...).
 * - `fg` / `fg-*`: text and icons; `fg-on-<fill>` is foreground drawn over that fill (`fg-on-accent`, `fg-on-tile-1`).
 * - `line` / `line-*`: borders, dividers, strokes, and focus rings (`line-hair`, `line-focus`, `line-well`).
 * - `fill-*`: control fills, selection and hover, translucent fills, scrims (`fill-regular`, `fill-selected`, `fill-scrim`).
 * - Role color families, where the family name is the purpose: `accent` (brand and interaction), `status-<attention|active|done|idle>` (agent states),
 *   `danger` (destructive actions and errors), `tile-<n>` (Space and Workspace initial squares). `-dim` is a tinted wash of the color; `-ring` is its outline stroke.
 * Classify new tokens before naming them; the naming gate in `tokens.test.ts` blocks non-conforming and retired names.
 */
import type { ContrastRequirement } from "./contrast.ts";
import { absent, type Absent, type ModeValues, type TokenValue } from "./modes.ts";
import { ANDROID, type FamilyPalette, IOS, TILES, WEB } from "./primitives.ts";

export interface ColorToken {
  /** Usage description (English), emitted into the design system catalog. */
  readonly usage: string;
  readonly values: ModeValues;
  /** Bridged by default to Tailwind `--color-<name>` when present on web; set `false` for local slot overrides only. */
  readonly bridge?: false;
  /** Text / icon slots declare which surfaces they render on; the contrast gate asserts per mode. Required for `fg` / `fg-*`. */
  readonly contrast?: ContrastRequirement;
  /** When not to use (English); omitted tokens get a default by category prefix in the token reference, while easily confused slots specify it here. */
  readonly avoid?: string;
}

type Pair = readonly [dark: TokenValue, light: TokenValue];

export const NOT_ON_WEB: Absent = absent("Surface does not exist on Desk / Web boards");
export const NOT_ON_ANDROID: Absent = absent(
  "Surface does not exist on Android boards; M3 uses surface-container / state layers",
);
export const NOT_ON_MOBILE: Pair = [
  absent("UI surface does not exist on mobile (desktop-only)"),
  absent("UI surface does not exist on mobile (desktop-only)"),
];

/** Six modes side by side: one [dark, light] pair each for web / ios / android. */
export function modes(web: Pair, ios: Pair, android: Pair): ModeValues {
  return {
    "web-dark": web[0],
    "web-light": web[1],
    "ios-dark": ios[0],
    "ios-light": ios[1],
    "android-dark": android[0],
    "android-light": android[1],
  };
}

/** Shared across all three platforms. */
export function same(dark: string, light: string = dark): ModeValues {
  return modes([dark, light], [dark, light], [dark, light]);
}

/** Same key across all three board families. */
export function family(key: keyof FamilyPalette): ModeValues {
  return modes(
    [WEB.dark[key], WEB.light[key]],
    [IOS.dark[key], IOS.light[key]],
    [ANDROID.dark[key], ANDROID.light[key]],
  );
}

/** Web-only slot: omitted on mobile. */
export function webOnly(dark: string, light: string = dark): ModeValues {
  return modes([dark, light], NOT_ON_MOBILE, NOT_ON_MOBILE);
}

/** iOS-only slot. */
export function iosOnly(dark: string, light: string, android: Absent = NOT_ON_ANDROID): ModeValues {
  return modes([NOT_ON_WEB, NOT_ON_WEB], [dark, light], [android, android]);
}

function tile(index: 0 | 1 | 2 | 3, part: "fill" | "foreground"): ModeValues {
  return modes(
    [TILES.web.dark[index][part], TILES.web.light[index][part]],
    [TILES.ios.dark[index][part], TILES.ios.light[index][part]],
    [TILES.android.dark[index][part], TILES.android.light[index][part]],
  );
}

const TILE_NAMES = ["green", "cyan", "pink", "amber"] as const;

export function tileFill(index: 0 | 1 | 2 | 3): ColorToken {
  return {
    usage: `Space and Workspace initial square fill, ${TILE_NAMES[index]}.`,
    values: tile(index, "fill"),
  };
}

export function tileForeground(index: 0 | 1 | 2 | 3): ColorToken {
  const fill = `tile-${index + 1}`;
  return {
    usage: `Space and Workspace initial letter on ${fill}.`,
    values: tile(index, "foreground"),
    contrast: {
      on: [
        { tint: fill, over: "surface-canvas" },
        { tint: fill, over: "surface-card" },
      ],
      role: "text",
    },
  };
}

/** Status colors (Needs you / In progress / Done): dots, icons, and short labels, 3:1. */
export const STATUS_CONTRAST: ContrastRequirement = {
  on: [
    "surface-canvas",
    "surface-card",
    "surface-ground",
    "surface-card-dim",
    "surface-pane",
    "surface-pane-dim",
    "surface-pane-solo",
  ],
  role: "icon",
};

/** Bot avatar halftone dot colors (ADR-0052): shared across all three platforms, used only for dots, never as status colors. */
export function botDots(name: string, dark: string, light: string): ColorToken {
  return {
    usage: `Bot avatar halftone dots, ${name} accent (decision 0052).`,
    avoid: "Not for agent or task status, links or selection; only the dots of a Bot avatar.",
    values: same(dark, light),
    contrast: STATUS_CONTRAST,
  };
}

/** Space label colors (decision 0072): a fixed eight-color palette shared across all three platforms, used only for label dots. */
export function labelDot(name: string, dark: string, light: string): ColorToken {
  return {
    usage: `Space label dot, ${name} (decision 0072).`,
    avoid:
      "Not for Task status, priority, Bot avatars or text; only the color dot of a Space label.",
    values: same(dark, light),
    contrast: STATUS_CONTRAST,
  };
}

/** Surfaces a remote person's caret and avatar ring are drawn over: the Document and Task editors sit on cards. */
const PRESENCE_SURFACES = ["surface-canvas", "surface-card", "surface-card-dim"] as const;

/**
 * Presence colors (decision 0077): one color per remote person in a live editor, shared across all three platforms.
 * The same color draws the caret, the name tag fill, the avatar ring, and (as a 24% wash) the remote selection.
 */
export function presence(name: string, dark: string, light: string): ColorToken {
  return {
    usage: `Remote person presence, ${name}: caret, name tag fill, avatar ring, and the remote selection as a 24% wash (decision 0077).`,
    avoid:
      "Not for Space labels, Bot avatars, status, links or focus; only another person's live presence in an editor.",
    values: same(dark, light),
    contrast: { on: [...PRESENCE_SURFACES], role: "icon" },
  };
}

/** Semantic color token names, also the web CSS variable names `--<name>`. */
export const SURFACE_TOKEN_NAMES = [
  "surface-canvas",
  "surface-grouped",
  "surface-ground",
  "fg",
  "surface-card",
  "surface-card-dim",
  "surface-pane",
  "surface-pane-dim",
  "surface-pane-solo",
  "surface-card-plain",
  "fg-on-card",
  "surface-popover",
  "fg-on-popover",
  "surface-modal",
  "surface-sidebar",
  "surface-glass-tint",
  "surface-glass-tint-field",
  "surface-vibrancy",
  "fg-muted",
  "fg-subtle",
  "fg-request",
  "line-hair",
  "line",
  "line-input",
  "fill-selected",
  "fill-hover",
  "fill-primary",
  "fg-on-primary",
  "fill-primary-dim",
  "accent",
  "fg-on-accent",
  "accent-dim",
  "fg-on-accent-dim",
  "line-focus",
  "status-attention",
  "status-attention-dim",
  "status-active",
  "status-active-dim",
  "status-done",
  "status-done-dim",
  "status-idle",
  "status-attention-ring",
  "danger",
  "fg-on-danger",
  "fg-diff-added",
  "fill-diff-added",
  "fg-diff-removed",
  "fill-diff-removed",
  "fill-badge",
  "fill-scrim",
] as const;

export const PALETTE_TOKEN_NAMES = [
  "surface-glass",
  "line-glass",
  "line-glass-highlight",
  "fill-key",
  "fill-key-active",
  "surface-terminal",
  "fg-terminal",
  "fg-terminal-dim",
  "tile-1",
  "fg-on-tile-1",
  "tile-2",
  "fg-on-tile-2",
  "tile-3",
  "fg-on-tile-3",
  "tile-4",
  "fg-on-tile-4",
  "fg-bot-1",
  "fg-bot-2",
  "fg-bot-3",
  "fg-bot-4",
  "fg-bot-5",
  "label-gray",
  "label-red",
  "label-orange",
  "label-yellow",
  "label-green",
  "label-teal",
  "label-blue",
  "label-violet",
] as const;

export const PRESENCE_TOKEN_NAMES = [
  "line-presence-1",
  "line-presence-2",
  "line-presence-3",
  "line-presence-4",
  "fg-on-presence",
] as const;

export const CONTROL_TOKEN_NAMES = [
  "line-well",
  "line-well-focus",
  "line-control",
  "fill-scrollbar",
  "fill-scrollbar-hover",
  "surface-tooltip",
  "fg-on-tooltip",
  "line-card",
  "line-overlay",
  "line-overlay-divider",
  "fill-strong",
  "fill-regular",
  "fill-faint",
  "fill-segment",
  "fill-segment-on",
  "fill-chip",
  "surface-float",
  "surface-group",
  "fg-disabled",
  "fill-switch-off",
  "fill-switch-on",
  "fill-switch-thumb",
  "syntax-plain",
  "syntax-comment",
  "syntax-keyword",
  "syntax-string",
  "syntax-number",
  "syntax-function",
  "syntax-type",
  "syntax-variable",
  "syntax-operator",
  "syntax-tag",
  "syntax-attribute",
] as const;

export type SurfaceColorTokenName = (typeof SURFACE_TOKEN_NAMES)[number];
export type PaletteColorTokenName = (typeof PALETTE_TOKEN_NAMES)[number];
export type ControlColorTokenName = (typeof CONTROL_TOKEN_NAMES)[number];
export type PresenceColorTokenName = (typeof PRESENCE_TOKEN_NAMES)[number];
export type ColorTokenName =
  | SurfaceColorTokenName
  | PaletteColorTokenName
  | ControlColorTokenName
  | PresenceColorTokenName;
