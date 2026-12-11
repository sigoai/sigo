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

/** Reference another token (`var(--name)`), re-evaluated per scope; the mobile generator expands it in the same mode. */
export function ref(token: string): string {
  return `var(--${token})`;
}

export function mix(base: string, over: string, percent: number): string {
  return `color-mix(in oklch, ${base}, ${over} ${percent}%)`;
}

/** Semi-transparent foreground wash: works over any surface. */
export function foregroundWash(percent: number): string {
  return mix("transparent", ref("fg"), percent);
}

/** Board palette for one family. Keys follow the board variable meanings without platform names. */
export interface FamilyPalette {
  readonly background: string;
  readonly card: string;
  readonly modal: string;
  readonly foreground: string;
  readonly muted: string;
  readonly text3: string;
  readonly hair: string;
  readonly border: string;
  readonly accent: string;
  readonly accentForeground: string;
  readonly accentDim: string;
  readonly attention: string;
  readonly attentionDim: string;
  readonly active: string;
  readonly activeDim: string;
  readonly done: string;
  readonly doneDim: string;
  readonly destructive: string;
  readonly destructiveForeground: string;
  readonly scrim: string;
}

type Schemes<T> = { readonly dark: T; readonly light: T };

/** Desk / Web boards. */
export const WEB: Schemes<
  FamilyPalette & {
    readonly sidebar: string;
    readonly popover: string;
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
    popover: "#17171C",
    foreground: "#EDEDEF",
    muted: "#A1A1AA",
    text3: "#8B8B95",
    hair: "rgba(255,255,255,0.07)",
    border: "rgba(255,255,255,0.11)",
    selected: "rgba(255,255,255,0.07)",
    hover: "rgba(255,255,255,0.04)",
    primary: "#EDEDEF",
    primaryForeground: "#0B0B0D",
    accent: "#8B93FF",
    accentForeground: "#0B0B0D",
    accentDim: "rgba(139,147,255,0.14)",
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
    card: "#FFFFFF",
    modal: "#F1F1F3",
    popover: "#FFFFFF",
    foreground: "#18181B",
    muted: "#52525B",
    text3: "#5F5F69",
    hair: "rgba(0,0,0,0.07)",
    border: "rgba(0,0,0,0.1)",
    selected: "rgba(0,0,0,0.06)",
    hover: "rgba(0,0,0,0.035)",
    primary: "#18181B",
    primaryForeground: "#FFFFFF",
    accent: "#4F57D9",
    accentForeground: "#FFFFFF",
    accentDim: "rgba(79,87,217,0.1)",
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
 * Pane-card scheme (MainCards board, docs/design/README.md pane cards): ground, two card surfaces, segmented controls,
 * and needs-you ring. Dark mode uses larger lightness steps between surfaces than light mode because drop shadows are invisible on dark, so depth relies on surface fills.
 * The card scheme is a cross-platform pane layout (Desktop, Web, iPad split), so mobile also emits these values.
 */
export const CARD_SCHEME: Schemes<{
  readonly ground: string;
  readonly cardDim: string;
  readonly segBg: string;
  readonly segOn: string;
  readonly needsRing: string;
}> = {
  dark: {
    ground: "#050507",
    cardDim: "#1A1A20",
    segBg: "rgba(255,255,255,0.05)",
    segOn: "#2A2A32",
    needsRing: "rgba(248,113,113,0.45)",
  },
  light: {
    ground: "#E8E8EB",
    cardDim: "#FBFBFC",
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
    accent: "#8B93FF",
    accentForeground: "#0B0B0D",
    accentDim: "rgba(139,147,255,0.16)",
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
    muted: "rgba(60,60,67,0.72)",
    text3: "rgba(60,60,67,0.62)",
    hair: "rgba(60,60,67,0.22)",
    border: "rgba(60,60,67,0.22)",
    selected: "rgba(0,0,0,0.06)",
    accent: "#4F57D9",
    accentForeground: "#FFFFFF",
    accentDim: "rgba(79,87,217,0.1)",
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
    key: "rgba(0,0,0,0.06)",
    keyActive: "rgba(0,0,0,0.1)",
    switchTrackOff: "rgba(120,120,128,0.16)",
  },
};

/**
 * Android board (Material 3 tonal, seed = brand indigo, not Material You dynamic color).
 * The board omits error / on-error, so M3 baseline error tones are used.
 */
export const ANDROID: Schemes<FamilyPalette & { readonly onAccentDim: string }> = {
  dark: {
    background: "#121318",
    card: "#1E1F25",
    modal: "#292A30",
    foreground: "#E3E2E9",
    muted: "#C6C5D0",
    text3: "#A09FAA",
    hair: "#46464F",
    border: "#46464F",
    accent: "#BCC2FF",
    accentForeground: "#232A8E",
    accentDim: "#3A41A6",
    onAccentDim: "#DFE0FF",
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
    background: "#FBF8FF",
    card: "#EFEDF4",
    modal: "#E4E1EA",
    foreground: "#1A1B21",
    muted: "#46464F",
    text3: "#5F5E69",
    hair: "#C6C5D0",
    border: "#C6C5D0",
    accent: "#4F57D9",
    accentForeground: "#FFFFFF",
    accentDim: "#DFE0FF",
    onAccentDim: "#00105C",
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

/** Terminal canvas: shared across all three platforms, themed with appearance (Main / DeskStatePanes `--term-*`). */
export const TERMINAL: Schemes<{
  readonly background: string;
  readonly foreground: string;
  readonly dim: string;
}> = {
  dark: { background: "#0B0B0D", foreground: "#D4D4D9", dim: "#8A8A93" },
  light: { background: "#FCFCFD", foreground: "#27272A", dim: "#6B6B75" },
};

/** 16 ANSI colors, ordered per SGR 30-37 / 90-97. */
export type AnsiPalette = readonly [
  black: string,
  red: string,
  green: string,
  yellow: string,
  blue: string,
  magenta: string,
  cyan: string,
  white: string,
  brightBlack: string,
  brightRed: string,
  brightGreen: string,
  brightYellow: string,
  brightBlue: string,
  brightMagenta: string,
  brightCyan: string,
  brightWhite: string,
];

export interface TerminalPalette {
  readonly background: string;
  readonly foreground: string;
  readonly dim: string;
  readonly ansi: AnsiPalette;
}

/**
 * Desktop terminal schemes (DeskAppearance terminal colors). Background, foreground, dim, and ANSI green / amber come from the board card previews;
 * remaining ANSI colors are filled in at the same luminance to pass the contrast gate (foreground, dim, and chromatic ANSI >= 4.5:1 on each scheme background).
 * Sigo and Paper match the dark / light tiers of follow-theme `TERMINAL` (Paper uses `TERMINAL.light` #FCFCFD;
 * the board card wrote #FBFBFC, one step away, so we keep the existing cross-platform terminal background). Follow-theme is not a fourth scheme; see `terminalPalette`.
 */
export const TERMINAL_SCHEMES: {
  readonly sigo: TerminalPalette;
  readonly contrast: TerminalPalette;
  readonly paper: TerminalPalette;
} = {
  sigo: {
    ...TERMINAL.dark,
    ansi: [
      "#2A2A30",
      "#F07070",
      "#45C07F",
      "#F2A33A",
      "#6FA3FF",
      "#C98BF0",
      "#4FC1D6",
      "#D4D4D9",
      TERMINAL.dark.dim,
      "#FF9494",
      "#6FD9A0",
      "#FFC266",
      "#98B9FF",
      "#DDAAF7",
      "#7DD8E8",
      "#F4F4F6",
    ],
  },
  contrast: {
    background: "#000000",
    foreground: "#FFFFFF",
    dim: "#B5B5BD",
    ansi: [
      "#3F3F46",
      "#FF7A7A",
      "#5BE08F",
      "#FFC266",
      "#8AB4FF",
      "#E59CFF",
      "#6EE7F2",
      "#E4E4E7",
      "#B5B5BD",
      "#FFA3A3",
      "#8CF0B4",
      "#FFD999",
      "#B3CDFF",
      "#F0C2FF",
      "#A5F3FC",
      "#FFFFFF",
    ],
  },
  paper: {
    ...TERMINAL.light,
    ansi: [
      "#27272A",
      "#B91C1C",
      "#15803D",
      "#B45309",
      "#1D4ED8",
      "#A21CAF",
      "#0E7490",
      "#A1A1AA",
      TERMINAL.light.dim,
      "#991B1B",
      "#166534",
      "#92400E",
      "#1E40AF",
      "#86198F",
      "#155E75",
      "#D4D4D8",
    ],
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
    fill: "rgba(120,120,128,0.2)",
    fill2: "rgba(120,120,128,0.16)",
    fill3: "rgba(118,118,128,0.12)",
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
