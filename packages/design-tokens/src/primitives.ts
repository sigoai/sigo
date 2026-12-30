/**
 * Primitives layer: literals from the three board families and helpers for composing CSS colors. Imported only by `semantic`.
 *
 * Values come from the `.t-dark/.t-light` variables at the top of `docs/design/*.dc.html`:
 * - `WEB`: Desk / Web / MainCards boards (shared with desktop);
 * - `IOS`: IOS / IPad boards;
 * - `ANDROID`: AndroidInbox board (Material 3 tonal).
 * Minor drift within a family is normalized to the majority value (e.g. glass opacity, raised in DeskAddPhone) without creating extra tokens.
 * Mobile artifacts only support hex / rgba, so ios / android always specify sRGB literals.
 */

import type { FamilyPalette, Schemes } from "./primitives-helpers.ts";

export { foregroundWash, mix, ref, type FamilyPalette } from "./primitives-helpers.ts";
export {
  TERMINAL,
  TERMINAL_SCHEMES,
  type AnsiPalette,
  type TerminalPalette,
} from "./primitives-terminal.ts";

/** Desk / Web boards. */
export const WEB: Schemes<
  FamilyPalette & {
    readonly sidebar: string;
    readonly popover: string;
    readonly group: string;
    readonly selected: string;
    readonly hover: string;
    readonly primary: string;
    readonly primaryForeground: string;
  }
> = {
  dark: {
    background: "#0B0B0D",
    sidebar: "#0F0F12",
    card: "#1D1D23",
    modal: "#1B1B20",
    // Decision 0171: raised surfaces are lighter than the page they float on
    popover: "#26262D",
    // card + 8% toward foreground, as a literal: Chromium drops the hue of near-grey oklch mixes and renders them pink
    group: "#2B2B31",
    foreground: "#EDEDEF",
    muted: "#A9A9B2",
    text3: "#9E9EA8",
    hair: "rgba(255,255,255,0.07)",
    border: "rgba(255,255,255,0.11)",
    selected: "rgba(255,255,255,0.07)",
    hover: "rgba(255,255,255,0.04)",
    primary: "#EDEDEF",
    primaryForeground: "#0B0B0D",
    accent: "#EDEDEF",
    accentForeground: "#0B0B0D",
    accentDim: "rgba(255,255,255,0.1)",
    attention: "#F87171",
    attentionDim: "rgba(248,113,113,0.14)",
    active: "#F2A33A",
    activeDim: "rgba(242,163,58,0.12)",
    done: "#45C07F",
    doneDim: "rgba(69,192,127,0.14)",
    destructive: "#F87171",
    destructiveForeground: "#0B0B0D",
    scrim: "rgba(0,0,0,0.5)",
  },
  light: {
    background: "#FFFFFF",
    sidebar: "#F7F7F8",
    card: "#FAFAFB",
    modal: "#F4F4F6",
    popover: "#FFFFFF",
    group: "#FFFFFF",
    foreground: "#18181B",
    muted: "#55565E",
    text3: "#66676F",
    hair: "rgba(0,0,0,0.06)",
    border: "rgba(0,0,0,0.085)",
    selected: "rgba(0,0,0,0.05)",
    hover: "rgba(0,0,0,0.03)",
    primary: "#18181B",
    primaryForeground: "#FFFFFF",
    accent: "#18181B",
    accentForeground: "#FFFFFF",
    accentDim: "rgba(0,0,0,0.07)",
    attention: "#DC2626",
    attentionDim: "rgba(220,38,38,0.09)",
    active: "#B45309",
    activeDim: "rgba(180,83,9,0.09)",
    done: "#15803D",
    doneDim: "rgba(21,128,61,0.1)",
    destructive: "#DC2626",
    destructiveForeground: "#FFFFFF",
    scrim: "rgba(24,24,27,0.28)",
  },
};

/**
 * Pane-card scheme (MainCards board, docs/design/README.md pane cards): ground, focused and unfocused pane surfaces,
 * secondary recessed card surface, segmented controls, and needs-you ring. All mixes are pre-computed sRGB literals so
 * neutral cold grays do not drift warm under oklch interpolation (decision 0138).
 * The card scheme is a cross-platform pane layout (Desktop, Web, iPad split), so mobile also emits these values.
 */
export const CARD_SCHEME: Schemes<{
  readonly ground: string;
  readonly pane: string;
  readonly paneDim: string;
  readonly cardDim: string;
  readonly segBg: string;
  readonly segOn: string;
  readonly needsRing: string;
}> = {
  dark: {
    // Decision 0171: the near-black of the brand boards, not pure black
    ground: "#0B0B0E",
    pane: "#1D1D23",
    // One step from cardDim toward ground
    paneDim: "#15151A",
    cardDim: "#1A1A20",
    // Dark segmented controls: a recessed track and a lighter thumb, so the selection reads on card, group and ground
    // without a shadow (decision 0059) while fg-muted on the thumb keeps 4.5:1.
    segBg: "rgba(0,0,0,0.22)",
    segOn: "#36363E",
    needsRing: "rgba(248,113,113,0.45)",
  },
  light: {
    // Decision 0162: lighter neutral ground; unfocused #F6F6F7 panes still separate from it and from white without a border (0138)
    ground: "#EEEEF0",
    pane: "#FFFFFF",
    paneDim: "#F6F6F7",
    cardDim: "#F6F6F7",
    segBg: "rgba(0,0,0,0.05)",
    segOn: "#FFFFFF",
    needsRing: "rgba(220,38,38,0.32)",
  },
};

/** iOS needs-you ring follows system red (RequestCard `platform=ios`, decision 0008 revision). */
export const IOS_NEEDS_RING: Schemes<string> = {
  dark: "rgba(255,69,58,0.38)",
  light: "rgba(215,0,21,0.28)",
};

/** iOS / iPad boards (iOS 27 system colors). */
export const IOS: Schemes<
  FamilyPalette & {
    readonly groupedBackground: string;
    readonly sidebar: string;
    readonly selected: string;
    readonly badge: string;
    readonly glass: string;
    readonly glassEdge: string;
    readonly glassHighlight: string;
    readonly key: string;
    readonly keyActive: string;
    readonly switchTrackOff: string;
  }
> = {
  dark: {
    background: "#000000",
    groupedBackground: "#000000",
    sidebar: "#111113",
    card: "#1C1C1E",
    modal: "#1C1C1E",
    foreground: "#FFFFFF",
    muted: "rgba(235,235,245,0.62)",
    text3: "rgba(235,235,245,0.48)",
    hair: "rgba(84,84,88,0.55)",
    border: "rgba(84,84,88,0.55)",
    selected: "rgba(255,255,255,0.1)",
    accent: "#FFFFFF",
    accentForeground: "#000000",
    accentDim: "rgba(255,255,255,0.14)",
    attention: "#FF453A",
    attentionDim: "rgba(255,69,58,0.16)",
    active: "#FF9F0A",
    activeDim: "rgba(255,159,10,0.16)",
    done: "#30D158",
    doneDim: "rgba(48,209,88,0.16)",
    destructive: "#FF453A",
    destructiveForeground: "#FFFFFF",
    badge: "#FF453A",
    scrim: "rgba(0,0,0,0.5)",
    glass: "rgba(38,38,42,0.66)",
    glassEdge: "rgba(255,255,255,0.16)",
    glassHighlight: "rgba(255,255,255,0.08)",
    key: "rgba(255,255,255,0.1)",
    keyActive: "rgba(255,255,255,0.2)",
    switchTrackOff: "rgba(120,120,128,0.36)",
  },
  light: {
    background: "#FFFFFF",
    groupedBackground: "#F2F2F7",
    sidebar: "#F2F2F7",
    card: "#FFFFFF",
    modal: "#FFFFFF",
    foreground: "#000000",
    muted: "rgba(60,60,67,0.75)",
    text3: "rgba(60,60,67,0.62)",
    hair: "rgba(60,60,67,0.22)",
    border: "rgba(60,60,67,0.22)",
    selected: "rgba(0,0,0,0.06)",
    accent: "#000000",
    accentForeground: "#FFFFFF",
    accentDim: "rgba(0,0,0,0.07)",
    attention: "#D70015",
    attentionDim: "rgba(215,0,21,0.1)",
    active: "#C2410C",
    activeDim: "rgba(194,65,12,0.1)",
    done: "#248A3D",
    doneDim: "rgba(36,138,61,0.12)",
    destructive: "#D70015",
    destructiveForeground: "#FFFFFF",
    badge: "#D70015",
    scrim: "rgba(0,0,0,0.25)",
    glass: "rgba(250,250,252,0.78)",
    glassEdge: "rgba(0,0,0,0.08)",
    glassHighlight: "rgba(255,255,255,0.9)",
    key: "rgba(0,0,0,0.04)",
    keyActive: "rgba(0,0,0,0.08)",
    switchTrackOff: "rgba(120,120,128,0.16)",
  },
};

/**
 * Android board (Material 3 monochrome roles on zinc neutrals, decision 0176; not Material You dynamic color).
 * The board omits error / on-error, so M3 baseline error tones are used.
 */
export const ANDROID: Schemes<FamilyPalette & { readonly onAccentDim: string }> = {
  dark: {
    background: "#121214",
    card: "#1E1E22",
    modal: "#29292D",
    foreground: "#E4E4E7",
    muted: "#C7C7CC",
    text3: "#A1A1A8",
    hair: "#47474C",
    border: "#47474C",
    accent: "#E4E4E7",
    accentForeground: "#1B1B1E",
    accentDim: "#3A3A3F",
    onAccentDim: "#E4E4E7",
    attention: "#FFB4AB",
    attentionDim: "#531410",
    active: "#FFB86B",
    activeDim: "#40300F",
    done: "#7FDB9B",
    doneDim: "#1F3A28",
    destructive: "#FFB4AB",
    destructiveForeground: "#690005",
    scrim: "rgba(0,0,0,0.32)",
  },
  light: {
    background: "#FAFAFB",
    card: "#EFEFF1",
    modal: "#E4E4E7",
    foreground: "#1B1B1E",
    muted: "#47474C",
    text3: "#5F5F66",
    hair: "#C7C7CC",
    border: "#C7C7CC",
    accent: "#1B1B1E",
    accentForeground: "#FFFFFF",
    accentDim: "#DCDCE0",
    onAccentDim: "#1B1B1E",
    attention: "#BA1A1A",
    attentionDim: "#FFDAD6",
    active: "#A44E00",
    activeDim: "#FFDDB7",
    done: "#1B6D35",
    doneDim: "#C9F0D3",
    destructive: "#BA1A1A",
    destructiveForeground: "#FFFFFF",
    scrim: "rgba(0,0,0,0.32)",
  },
};

export interface Tile {
  readonly fill: string;
  readonly foreground: string;
}

/** Four colors for Space and Workspace initial squares. */
export type TileSet = readonly [green: Tile, cyan: Tile, pink: Tile, amber: Tile];

/**
 * Space and Workspace initial squares: green / cyan / pink / amber.
 * The board's second `--tile-e` used blue, but blue is reserved for In progress, so per ADR it was replaced with cyan (new value, passes contrast gate).
 * Android board lacks pink, so M3 tonal container / on-container colors are filled in.
 */
export const TILES: {
  readonly web: Schemes<TileSet>;
  readonly ios: Schemes<TileSet>;
  readonly android: Schemes<TileSet>;
} = {
  web: {
    dark: [
      { fill: "rgba(69,192,127,0.16)", foreground: "#86D9AD" },
      { fill: "rgba(34,211,238,0.14)", foreground: "#7DD8E8" },
      { fill: "rgba(232,121,169,0.16)", foreground: "#F0A6C6" },
      { fill: "rgba(242,163,58,0.16)", foreground: "#F5C27D" },
    ],
    light: [
      { fill: "rgba(21,128,61,0.12)", foreground: "#166534" },
      { fill: "rgba(14,116,144,0.12)", foreground: "#155E75" },
      { fill: "rgba(190,24,93,0.1)", foreground: "#9D174D" },
      { fill: "rgba(180,83,9,0.12)", foreground: "#92400E" },
    ],
  },
  ios: {
    dark: [
      { fill: "rgba(48,209,88,0.18)", foreground: "#7EE29A" },
      { fill: "rgba(100,210,255,0.18)", foreground: "#9CE3FF" },
      { fill: "rgba(255,55,95,0.18)", foreground: "#FF8FA6" },
      { fill: "rgba(255,159,10,0.18)", foreground: "#FFC66B" },
    ],
    light: [
      { fill: "rgba(36,138,61,0.12)", foreground: "#1B6B2F" },
      { fill: "rgba(0,130,153,0.12)", foreground: "#00606F" },
      { fill: "rgba(215,0,72,0.1)", foreground: "#A0003A" },
      { fill: "rgba(194,65,12,0.12)", foreground: "#9A3412" },
    ],
  },
  android: {
    dark: [
      { fill: "#1F3A28", foreground: "#9EE6B3" },
      { fill: "#00363F", foreground: "#9EEFFD" },
      { fill: "#5B1134", foreground: "#FFB0CB" },
      { fill: "#40300F", foreground: "#FFCF8A" },
    ],
    light: [
      { fill: "#C9F0D3", foreground: "#0F4A22" },
      { fill: "#BEEFF8", foreground: "#00363F" },
      { fill: "#FFD9E3", foreground: "#5B1134" },
      { fill: "#FFDDB7", foreground: "#5A3500" },
    ],
  },
};

/** Mobile control fills: Apple systemFill / secondary / tertiary raw values (shared with Android since M3 has no direct slot). */
export const MOBILE_FILLS = {
  light: {
    fill: "rgba(120,120,128,0.12)",
    fill2: "rgba(120,120,128,0.08)",
    fill3: "rgba(118,118,128,0.06)",
  },
  dark: {
    fill: "rgba(120,120,128,0.16)",
    fill2: "rgba(120,120,128,0.08)",
    fill3: "rgba(118,118,128,0.06)",
  },
} as const;

/** Web control fills: `foregroundWash` percentages that work over any surface. */
export const WEB_FILLS = {
  dark: { fill: 12, fill2: 8, fill3: 4 },
  light: { fill: 8, fill2: 6, fill3: 4 },
} as const;
