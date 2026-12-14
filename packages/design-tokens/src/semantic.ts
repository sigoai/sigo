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
import {
  ANDROID,
  CARD_SCHEME,
  type FamilyPalette,
  foregroundWash,
  IOS,
  IOS_NEEDS_RING,
  mix,
  MOBILE_FILLS,
  ref,
  TERMINAL,
  TILES,
  WEB,
  WEB_FILLS,
} from "./primitives.ts";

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

const NOT_ON_WEB = absent("Surface does not exist on Desk / Web boards");
const NOT_ON_ANDROID = absent(
  "Surface does not exist on Android boards; M3 uses surface-container / state layers",
);
const NOT_ON_MOBILE: Pair = [
  absent("UI surface does not exist on mobile (desktop-only)"),
  absent("UI surface does not exist on mobile (desktop-only)"),
];

/** Six modes side by side: one [dark, light] pair each for web / ios / android. */
function modes(web: Pair, ios: Pair, android: Pair): ModeValues {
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
function same(dark: string, light: string = dark): ModeValues {
  return modes([dark, light], [dark, light], [dark, light]);
}

/** Same key across all three board families. */
function family(key: keyof FamilyPalette): ModeValues {
  return modes(
    [WEB.dark[key], WEB.light[key]],
    [IOS.dark[key], IOS.light[key]],
    [ANDROID.dark[key], ANDROID.light[key]],
  );
}

/** Web-only slot: omitted on mobile. */
function webOnly(dark: string, light: string = dark): ModeValues {
  return modes([dark, light], NOT_ON_MOBILE, NOT_ON_MOBILE);
}

/** iOS-only slot. */
function iosOnly(dark: string, light: string, android: Absent = NOT_ON_ANDROID): ModeValues {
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

function tileFill(index: 0 | 1 | 2 | 3): ColorToken {
  return {
    usage: `Space and Workspace initial square fill, ${TILE_NAMES[index]}.`,
    values: tile(index, "fill"),
  };
}

function tileForeground(index: 0 | 1 | 2 | 3): ColorToken {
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
const STATUS_CONTRAST: ContrastRequirement = {
  on: ["surface-canvas", "surface-card", "surface-ground", "surface-card-dim"],
  role: "icon",
};

/** Bot avatar halftone dot colors (ADR-0052): shared across all three platforms, used only for dots, never as status colors. */
function botDots(name: string, dark: string, light: string): ColorToken {
  return {
    usage: `Bot avatar halftone dots, ${name} accent (decision 0052).`,
    avoid: "Not for agent or task status, links or selection; only the dots of a Bot avatar.",
    values: same(dark, light),
    contrast: STATUS_CONTRAST,
  };
}

/** Space label colors (decision 0072): a fixed eight-color palette shared across all three platforms, used only for label dots. */
function labelDot(name: string, dark: string, light: string): ColorToken {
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
function presence(name: string, dark: string, light: string): ColorToken {
  return {
    usage: `Remote person presence, ${name}: caret, name tag fill, avatar ring, and the remote selection as a 24% wash (decision 0077).`,
    avoid:
      "Not for Space labels, Bot avatars, status, links or focus; only another person's live presence in an editor.",
    values: same(dark, light),
    contrast: { on: [...PRESENCE_SURFACES], role: "icon" },
  };
}

/** Semantic color token names, also the web CSS variable names `--<name>`. */
export type ColorTokenName =
  | "surface-canvas"
  | "surface-grouped"
  | "surface-ground"
  | "fg"
  | "surface-card"
  | "surface-card-dim"
  | "surface-card-plain"
  | "fg-on-card"
  | "surface-popover"
  | "fg-on-popover"
  | "surface-modal"
  | "surface-sidebar"
  | "surface-vibrancy"
  | "fill-primary"
  | "fg-on-primary"
  | "fill-primary-dim"
  | "fg-muted"
  | "fg-subtle"
  | "fg-request"
  | "line-hair"
  | "line"
  | "line-input"
  | "fill-selected"
  | "fill-hover"
  | "accent"
  | "fg-on-accent"
  | "accent-dim"
  | "fg-on-accent-dim"
  | "line-focus"
  | "status-attention"
  | "status-attention-dim"
  | "status-active"
  | "status-active-dim"
  | "status-done"
  | "status-done-dim"
  | "status-idle"
  | "status-attention-ring"
  | "danger"
  | "fg-on-danger"
  | "fg-diff-added"
  | "fill-diff-added"
  | "fg-diff-removed"
  | "fill-diff-removed"
  | "fill-badge"
  | "fill-scrim"
  | "surface-glass"
  | "line-glass"
  | "line-glass-highlight"
  | "fill-key"
  | "fill-key-active"
  | "surface-terminal"
  | "fg-terminal"
  | "fg-terminal-dim"
  | "tile-1"
  | "fg-on-tile-1"
  | "tile-2"
  | "fg-on-tile-2"
  | "tile-3"
  | "fg-on-tile-3"
  | "tile-4"
  | "fg-on-tile-4"
  | "fg-bot-1"
  | "fg-bot-2"
  | "fg-bot-3"
  | "fg-bot-4"
  | "fg-bot-5"
  | "label-gray"
  | "label-red"
  | "label-orange"
  | "label-yellow"
  | "label-green"
  | "label-teal"
  | "label-blue"
  | "label-violet"
  | "line-presence-1"
  | "line-presence-2"
  | "line-presence-3"
  | "line-presence-4"
  | "fg-on-presence"
  | "line-well"
  | "line-well-focus"
  | "line-control"
  | "fill-scrollbar"
  | "fill-scrollbar-hover"
  | "surface-tooltip"
  | "fg-on-tooltip"
  | "line-card"
  | "line-overlay"
  | "line-overlay-divider"
  | "fill-strong"
  | "fill-regular"
  | "fill-faint"
  | "fill-segment"
  | "fill-segment-on"
  | "fill-chip"
  | "surface-float"
  | "fg-disabled"
  | "fill-switch-off"
  | "fill-switch-on"
  | "fill-switch-thumb"
  | "syntax-plain"
  | "syntax-comment"
  | "syntax-keyword"
  | "syntax-string"
  | "syntax-number"
  | "syntax-function"
  | "syntax-type"
  | "syntax-variable"
  | "syntax-operator"
  | "syntax-tag"
  | "syntax-attribute";

export const COLOR_TOKENS: Readonly<Record<ColorTokenName, ColorToken>> = {
  // -- Surfaces --
  "surface-canvas": {
    usage:
      "Page canvas, the lowest surface. Web is near-black / white; iOS is pure black / white; Android is the M3 surface.",
    values: family("background"),
  },
  "surface-grouped": {
    usage:
      "Canvas behind inset grouped lists (iOS settings-style screens). Android falls back to background.",
    values: modes(
      [NOT_ON_WEB, NOT_ON_WEB],
      [IOS.dark.groupedBackground, IOS.light.groupedBackground],
      [ref("surface-canvas"), ref("surface-canvas")],
    ),
  },
  "surface-ground": {
    usage:
      "Window ground of the pane-card layout: sidebar, tab bar, status bar and the gaps between cards sit directly on it.",
    values: same(CARD_SCHEME.dark.ground, CARD_SCHEME.light.ground),
  },
  fg: {
    usage:
      "Primary text and icons on surface-canvas, surface-card, surface-popover and surface-modal.",
    values: family("foreground"),
    contrast: {
      on: [
        "surface-canvas",
        "surface-card",
        "surface-modal",
        "surface-ground",
        "surface-card-dim",
        "fill-segment-on",
      ],
      role: "text",
    },
  },
  "surface-card": {
    usage:
      "Raised panels and grouped sections (web --surface, iOS card, Android surface-container).",
    values: family("card"),
  },
  "surface-card-dim": {
    usage:
      "Unfocused pane card surface. Focus is the brighter card surface plus the lift shadow; content never dims.",
    avoid: "Not for dimming content: focus never lowers content opacity.",
    values: same(CARD_SCHEME.dark.cardDim, CARD_SCHEME.light.cardDim),
  },
  "surface-card-plain": {
    usage:
      "Card on a plain (non-grouped) mobile page, e.g. the iOS Inbox handoff card (iOS secondarySystemBackground). Android falls back to card.",
    values: modes(
      [NOT_ON_WEB, NOT_ON_WEB],
      [IOS.dark.card, IOS.light.groupedBackground],
      [ref("surface-card"), ref("surface-card")],
    ),
  },
  "fg-on-card": {
    usage: "Text on surface-card.",
    values: same(ref("fg")),
    contrast: { on: ["surface-card"], role: "text" },
  },
  "surface-popover": {
    usage: "Overlay surface: dropdown, select, popover, context menu, command palette.",
    values: webOnly(WEB.dark.popover, WEB.light.popover),
  },
  "fg-on-popover": {
    usage: "Text on surface-popover.",
    values: webOnly(ref("fg")),
    contrast: { on: ["surface-popover"], role: "text" },
  },
  "surface-modal": {
    usage:
      "Raised surface for dialogs and sheets (web --raised, iOS sheet, Android surface-container-high).",
    values: family("modal"),
  },
  "surface-sidebar": {
    usage: "Sidebar surface (desktop panel, iPad sidebar).",
    values: modes(
      [WEB.dark.sidebar, WEB.light.sidebar],
      [IOS.dark.sidebar, IOS.light.sidebar],
      [NOT_ON_ANDROID, NOT_ON_ANDROID],
    ),
  },

  "surface-vibrancy": {
    usage:
      "Translucent material of floating panels (desktop sidebar, home panel): surface-sidebar at 78% under a CSS backdrop blur. macOS desktop lets native vibrancy show through instead (decision 0055).",
    avoid:
      "Not for the main area or pane cards, which stay opaque (decision 0021); not for text-bearing overlays without a blur fallback.",
    values: webOnly(
      mix("transparent", ref("surface-sidebar"), 78),
      mix("transparent", ref("surface-sidebar"), 78),
    ),
  },

  // -- Text and lines --
  "fg-muted": {
    usage: "Secondary text: labels, column headers, timestamps.",
    values: family("muted"),
    // surface-ground is excluded from the general gate: iOS light secondary text on MainCards ground is only 4.36:1 and mobile has no screen drawn on ground yet;
    // the web surface-ground pairing is asserted by the web card-scheme unit test.
    contrast: {
      on: ["surface-canvas", "surface-card", "surface-card-dim", "fill-segment-on"],
      role: "text",
    },
  },
  "fg-subtle": {
    usage: "Tertiary text and idle status. Never for essential information.",
    avoid: "Not for essential information or body text.",
    values: family("text3"),
    contrast: {
      on: ["surface-canvas", "surface-card", "surface-ground", "surface-card-dim"],
      role: "icon",
    },
  },
  "fg-request": {
    usage:
      "Excerpt of a pending request in an Inbox row: primary text on iOS (IOSInbox), secondary on Android (AndroidInbox on-surface-variant).",
    values: modes(
      [NOT_ON_WEB, NOT_ON_WEB],
      [ref("fg"), ref("fg")],
      [ref("fg-muted"), ref("fg-muted")],
    ),
    contrast: { on: ["surface-canvas", "surface-card"], role: "text" },
  },
  "line-hair": {
    usage: "Hairline divider that reads on any surface (iOS separator, Android outline-variant).",
    values: family("hair"),
  },
  line: {
    usage: "Control and container borders.",
    values: family("border"),
  },
  "line-input": {
    usage: "Generic input border.",
    values: same(ref("line")),
  },
  "fill-selected": {
    usage:
      "Neutral selected-row fill (desktop, iPhone). The iPad sidebar selection uses accent-dim instead.",
    avoid: "Not for the iPad sidebar selection (accent-dim) or for hover (fill-hover).",
    values: modes(
      [WEB.dark.selected, WEB.light.selected],
      [IOS.dark.selected, IOS.light.selected],
      [NOT_ON_ANDROID, NOT_ON_ANDROID],
    ),
  },
  "fill-hover": {
    usage: "Pointer hover fill on rows and ghost controls.",
    values: webOnly(WEB.dark.hover, WEB.light.hover),
  },

  // -- Actions and emphasis --
  "fill-primary": {
    usage:
      "Primary button fill. Web is the neutral high-contrast --btn; iOS and Android use the accent.",
    values: modes(
      [WEB.dark.primary, WEB.light.primary],
      [ref("accent"), ref("accent")],
      [ref("accent"), ref("accent")],
    ),
  },
  "fg-on-primary": {
    usage: "Text on fill-primary.",
    values: modes(
      [WEB.dark.primaryForeground, WEB.light.primaryForeground],
      [ref("fg-on-accent"), ref("fg-on-accent")],
      [ref("fg-on-accent"), ref("fg-on-accent")],
    ),
    contrast: { on: ["fill-primary"], role: "text" },
  },
  "fill-primary-dim": {
    usage: "Primary at low alpha for tinted fills.",
    values: modes(
      [mix("transparent", ref("fill-primary"), 14), mix("transparent", ref("fill-primary"), 12)],
      [ref("accent-dim"), ref("accent-dim")],
      [ref("accent-dim"), ref("accent-dim")],
    ),
  },
  accent: {
    usage:
      "Brand indigo: links, focus, the selected tab, toggles, the iPad sidebar selection. Never a status.",
    avoid: "Not for agent status (use status-*) or destructive actions (use danger).",
    values: family("accent"),
    contrast: {
      on: ["surface-canvas", "surface-card", "surface-ground", "surface-card-dim"],
      role: "icon",
    },
  },
  "fg-on-accent": {
    usage: "Text and icons on an accent fill.",
    values: family("accentForeground"),
    contrast: { on: ["accent"], role: "text" },
  },
  "accent-dim": {
    usage: "Accent tinted fill: selected chip, iPad sidebar selection, Android primary-container.",
    values: family("accentDim"),
  },
  "fg-on-accent-dim": {
    usage:
      "Icons and text on an accent-dim fill: the selected Android navigation icon (M3 on-secondary-container). Web and iOS follow the accent.",
    values: modes(
      [ref("accent"), ref("accent")],
      [ref("accent"), ref("accent")],
      [ANDROID.dark.onAccentDim, ANDROID.light.onAccentDim],
    ),
    contrast: { on: ["accent-dim"], role: "icon" },
  },
  "line-focus": {
    usage: "Focus ring. Follows the accent.",
    values: same(ref("accent")),
  },

  // -- Status (four states, platform-native colors) --
  "status-attention": {
    usage: "Needs you: approvals, questions, and errors waiting for input.",
    values: family("attention"),
    contrast: STATUS_CONTRAST,
  },
  "status-attention-dim": {
    usage: "Tinted fill behind needs-you rows and badges.",
    values: family("attentionDim"),
  },
  "status-active": {
    usage: "Agent in progress (amber/yellow pulsing dot, decision 0008 revision).",
    avoid: "Not for links, focus or selection; those are accent.",
    values: family("active"),
    contrast: STATUS_CONTRAST,
  },
  "status-active-dim": {
    usage: "Tinted fill behind in-progress badges.",
    values: family("activeDim"),
  },
  "status-done": {
    usage: "Done (finished turn not yet viewed).",
    values: family("done"),
    contrast: STATUS_CONTRAST,
  },
  "status-done-dim": {
    usage: "Tinted fill behind done badges.",
    values: family("doneDim"),
  },
  "status-idle": {
    usage: "Idle: the tertiary text colour.",
    values: same(ref("fg-subtle")),
  },
  "status-attention-ring": {
    usage:
      "Low-saturation red ring around a pane card that needs you and is not focused. iOS follows the system red.",
    values: modes(
      [CARD_SCHEME.dark.needsRing, CARD_SCHEME.light.needsRing],
      [IOS_NEEDS_RING.dark, IOS_NEEDS_RING.light],
      [CARD_SCHEME.dark.needsRing, CARD_SCHEME.light.needsRing],
    ),
  },
  danger: {
    usage: "Danger: destructive actions and error states.",
    values: family("destructive"),
    contrast: {
      on: ["surface-canvas", "surface-card", "surface-ground", "surface-card-dim"],
      role: "icon",
    },
  },
  "fg-on-danger": {
    usage: "Text on a danger fill.",
    values: family("destructiveForeground"),
    contrast: {
      on: ["danger"],
      role: "text",
      contrastWaiver: {
        reason:
          "iOS 深色系统红 #FF453A 上的白字是平台原生配色（系统破坏性按钮、角标同此），沿用平台值，按 3:1 量",
        min: 3,
        modes: ["ios-dark"],
      },
    },
  },
  "fg-diff-added": {
    usage:
      "Added lines and the +N count in the read-only changes view (decision 0038). Follows the done green, but means added lines rather than Done.",
    values: same(ref("status-done")),
    contrast: STATUS_CONTRAST,
  },
  "fill-diff-added": {
    usage: "Tint behind an added line in a unified diff.",
    values: same(mix("transparent", ref("status-done"), 14)),
  },
  "fg-diff-removed": {
    usage:
      "Removed lines and the −N count in the read-only changes view. Follows danger, but a removed line is not an error.",
    values: same(ref("danger")),
    contrast: STATUS_CONTRAST,
  },
  "fill-diff-removed": {
    usage: "Tint behind a removed line in a unified diff.",
    values: same(mix("transparent", ref("danger"), 14)),
  },
  "fill-badge": {
    usage: "iOS unread / count badge fill (system red).",
    values: iosOnly(IOS.dark.badge, IOS.light.badge),
  },
  "fill-scrim": {
    usage: "Modal and sheet scrim.",
    values: family("scrim"),
  },

  // -- iOS materials and keycaps --
  "surface-glass": {
    usage:
      "Translucent fallback for floating bars below iOS 26 (iOS 26+ uses the native glassEffect).",
    values: iosOnly(IOS.dark.glass, IOS.light.glass),
  },
  "line-glass": {
    usage: "Outer hairline of a glass surface.",
    values: iosOnly(IOS.dark.glassEdge, IOS.light.glassEdge),
  },
  "line-glass-highlight": {
    usage: "Top inner highlight of a glass surface.",
    values: iosOnly(IOS.dark.glassHighlight, IOS.light.glassHighlight),
  },
  "fill-key": {
    usage: "Quick-reply and accessory keycap fill.",
    values: modes(
      [NOT_ON_WEB, NOT_ON_WEB],
      [IOS.dark.key, IOS.light.key],
      [IOS.dark.key, IOS.light.key],
    ),
  },
  "fill-key-active": {
    usage: "Keycap fill while pressed.",
    values: modes(
      [NOT_ON_WEB, NOT_ON_WEB],
      [IOS.dark.keyActive, IOS.light.keyActive],
      [IOS.dark.keyActive, IOS.light.keyActive],
    ),
  },

  // -- Terminal canvas --
  "surface-terminal": {
    usage: "Terminal canvas. Follows the theme.",
    values: same(TERMINAL.dark.background, TERMINAL.light.background),
  },
  "fg-terminal": {
    usage: "Terminal default text.",
    values: same(TERMINAL.dark.foreground, TERMINAL.light.foreground),
    contrast: { on: ["surface-terminal"], role: "text" },
  },
  "fg-terminal-dim": {
    usage: "Terminal dim text (prompts, faint output).",
    values: same(TERMINAL.dark.dim, TERMINAL.light.dim),
    contrast: { on: ["surface-terminal"], role: "text" },
  },

  // -- Space and Workspace initial squares --
  "tile-1": tileFill(0),
  "fg-on-tile-1": tileForeground(0),
  "tile-2": tileFill(1),
  "fg-on-tile-2": tileForeground(1),
  "tile-3": tileFill(2),
  "fg-on-tile-3": tileForeground(2),
  "tile-4": tileFill(3),
  "fg-on-tile-4": tileForeground(3),

  // -- Bot avatar halftone dots (ADR-0052): one accent color per Bot, avoiding status colors and indigo --
  "fg-bot-1": botDots("violet", "#B39DFF", "#6D4ED8"),
  "fg-bot-2": botDots("teal", "#4FD1C5", "#0F766E"),
  "fg-bot-3": botDots("rose", "#F472B6", "#BE185D"),
  "fg-bot-4": botDots("olive", "#B5C46A", "#5B6B1A"),
  "fg-bot-5": botDots("slate", "#AEB6C4", "#4B5563"),

  // -- Space label palette (decision 0072): eight fixed colors a Space Owner picks from --
  "label-gray": labelDot("gray", "#9CA3AF", "#6B7280"),
  "label-red": labelDot("red", "#F87171", "#DC2626"),
  "label-orange": labelDot("orange", "#FB923C", "#C2410C"),
  "label-yellow": labelDot("yellow", "#FACC15", "#A16207"),
  "label-green": labelDot("green", "#4ADE80", "#15803D"),
  "label-teal": labelDot("teal", "#2DD4BF", "#0F766E"),
  "label-blue": labelDot("blue", "#60A5FA", "#2563EB"),
  "label-violet": labelDot("violet", "#A78BFA", "#7C3AED"),

  // -- Live presence (decision 0077): remote people's carets, selections, and avatar rings; assigned in join order and reused after four --
  "line-presence-1": presence("purple", "#C084FC", "#7E22CE"),
  "line-presence-2": presence("teal", "#2DD4BF", "#0F766E"),
  "line-presence-3": presence("pink", "#F472B6", "#BE185D"),
  "line-presence-4": presence("sky", "#38BDF8", "#0369A1"),
  "fg-on-presence": {
    usage: "Name tag text on a line-presence-* fill.",
    avoid: "Not on any fill other than line-presence-*.",
    values: same("#0B0B0D", "#FFFFFF"),
    contrast: {
      on: ["line-presence-1", "line-presence-2", "line-presence-3", "line-presence-4"],
      role: "text",
    },
  },

  // -- Controls --
  "line-well": {
    usage: "Input-well border at rest: foreground at 11% alpha.",
    values: same(foregroundWash(11)),
  },
  "line-well-focus": {
    usage: "Input-well border while focused: foreground at 26% alpha.",
    values: same(foregroundWash(26)),
  },
  "line-control": {
    usage: "Unchecked checkbox and radio ring drawn on a transparent fill.",
    values: same(foregroundWash(32), foregroundWash(30)),
  },
  "fill-scrollbar": {
    usage: "Scrollbar thumb on a transparent track.",
    values: same(foregroundWash(13), foregroundWash(16)),
    bridge: false,
  },
  "fill-scrollbar-hover": {
    usage: "Scrollbar thumb on hover.",
    values: same(foregroundWash(24), foregroundWash(28)),
    bridge: false,
  },
  "surface-tooltip": {
    usage: "Tooltip surface: web dark follows surface-popover, web light is an inverted dark chip.",
    values: modes(
      [ref("surface-popover"), "#18181B"],
      [ref("surface-modal"), ref("surface-modal")],
      [ref("surface-modal"), ref("surface-modal")],
    ),
  },
  "fg-on-tooltip": {
    usage: "Text on tooltip.",
    values: modes(
      [ref("fg-on-popover"), "#FAFAFA"],
      [ref("fg"), ref("fg")],
      [ref("fg"), ref("fg")],
    ),
    contrast: { on: ["surface-tooltip"], role: "text" },
  },
  "line-card": {
    usage:
      "Outer 1px edge of a page-level card (ring, not border, so it takes no layout). Transparent on web dark.",
    values: modes(
      ["rgba(0,0,0,0)", ref("line")],
      ["rgba(255,255,255,0.08)", ref("line")],
      [ref("line"), ref("line")],
    ),
  },
  "line-overlay": {
    usage: "Outer hairline of a floating surface, translucent over any backdrop.",
    values: modes(
      [foregroundWash(9), ref("line")],
      [foregroundWash(9), foregroundWash(9)],
      [foregroundWash(9), foregroundWash(9)],
    ),
  },
  "line-overlay-divider": {
    usage: "Dividers inside an overlay.",
    values: modes(
      [mix(ref("surface-popover"), ref("fg"), 18), ref("line")],
      [foregroundWash(14), foregroundWash(14)],
      [foregroundWash(14), foregroundWash(14)],
    ),
    bridge: false,
  },
  "fill-strong": {
    usage:
      "Strongest translucent fill, reads the same on any surface: active icon button, selected chip.",
    values: modes(
      [foregroundWash(WEB_FILLS.dark.fill), foregroundWash(WEB_FILLS.light.fill)],
      [MOBILE_FILLS.dark.fill, MOBILE_FILLS.light.fill],
      [MOBILE_FILLS.dark.fill, MOBILE_FILLS.light.fill],
    ),
  },
  "fill-regular": {
    usage: "Regular translucent control fill: inputs, segmented tracks, secondary buttons.",
    values: modes(
      [foregroundWash(WEB_FILLS.dark.fill2), foregroundWash(WEB_FILLS.light.fill2)],
      [MOBILE_FILLS.dark.fill2, MOBILE_FILLS.light.fill2],
      [MOBILE_FILLS.dark.fill2, MOBILE_FILLS.light.fill2],
    ),
  },
  "fill-faint": {
    usage: "Faintest translucent fill: skeletons and icon bases.",
    values: modes(
      [foregroundWash(WEB_FILLS.dark.fill3), foregroundWash(WEB_FILLS.light.fill3)],
      [MOBILE_FILLS.dark.fill3, MOBILE_FILLS.light.fill3],
      [MOBILE_FILLS.dark.fill3, MOBILE_FILLS.light.fill3],
    ),
  },
  "fill-segment": {
    usage:
      "Neutral track of a segmented control and neutral notice strips on cards (pane-card layout).",
    values: same(CARD_SCHEME.dark.segBg, CARD_SCHEME.light.segBg),
  },
  "fill-segment-on": {
    usage:
      "Flat selected thumb of any segmented control or capsule tab track (tab bar, Terminal | Chat, settings segments); never paired with a shadow (decision 0059).",
    values: same(CARD_SCHEME.dark.segOn, CARD_SCHEME.light.segOn),
  },
  "fill-chip": {
    usage: "Solid key inside a filled track: selected segment.",
    values: modes(
      [ref("surface-card"), ref("surface-card")],
      ["#2C2C2E", "#FFFFFF"],
      [ref("surface-modal"), ref("surface-modal")],
    ),
  },
  "surface-float": {
    usage: "Opaque surface for controls floating above content. Web aliases surface-popover.",
    values: modes(
      [ref("surface-popover"), ref("surface-popover")],
      [ref("surface-modal"), ref("surface-modal")],
      [ref("surface-modal"), ref("surface-modal")],
    ),
    bridge: false,
  },
  "fg-disabled": {
    usage:
      "Label of a disabled control whose fill is fill-regular: only the fill dims, never the text.",
    values: same(ref("fg-muted")),
    contrast: { on: [{ tint: "fill-regular", over: "surface-card" }], role: "disabled" },
  },
  "fill-switch-off": {
    usage: "Switch track when off.",
    values: modes(
      ["rgba(255,255,255,0.16)", "rgba(0,0,0,0.14)"],
      [IOS.dark.switchTrackOff, IOS.light.switchTrackOff],
      ["#34353B", "#E3E1EA"],
    ),
  },
  "fill-switch-on": {
    usage:
      "Switch track when on. Follows system green (status-done) on iOS (IOSSettings board / HIG) and accent on Web and Android.",
    values: modes(
      [ref("accent"), ref("accent")],
      [ref("status-done"), ref("status-done")],
      [ref("accent"), ref("accent")],
    ),
  },
  "fill-switch-thumb": {
    usage: "White thumb of system controls, white in every scheme.",
    values: same("#FFFFFF"),
  },

  // -- Code syntax highlighting (ADR-0039, SIGO-424): CSS-variables theme shared across Web, Desktop, and Mobile --
  "syntax-plain": {
    usage: "Default code foreground in file peek, file pane, diff, and Markdown code blocks.",
    values: same(ref("fg")),
    contrast: { on: ["surface-modal", "surface-card"], role: "text" },
  },
  "syntax-comment": {
    usage: "Code comments and docblocks.",
    values: same("#A1A3B0", "#595966"),
    contrast: { on: ["surface-modal", "surface-card"], role: "text" },
  },
  "syntax-keyword": {
    usage: "Language keywords, control flow, storage modifiers, and import/export statements.",
    values: same("#C4B5FD", "#6D28D9"),
    contrast: { on: ["surface-modal", "surface-card"], role: "text" },
  },
  "syntax-string": {
    usage: "String literals, template segments, and quoted values.",
    values: same("#6EE7B7", "#0D6E4E"),
    contrast: { on: ["surface-modal", "surface-card"], role: "text" },
  },
  "syntax-number": {
    usage: "Numeric literals, booleans, null/undefined, and language constants.",
    values: same("#FDBA74", "#9A4306"),
    contrast: { on: ["surface-modal", "surface-card"], role: "text" },
  },
  "syntax-function": {
    usage: "Function, method, and macro names.",
    values: same("#93C5FD", "#1D4ED8"),
    contrast: { on: ["surface-modal", "surface-card"], role: "text" },
  },
  "syntax-type": {
    usage: "Types, classes, interfaces, enums, namespaces, and JSX component names.",
    values: same("#67E8F9", "#0E6B7E"),
    contrast: { on: ["surface-modal", "surface-card"], role: "text" },
  },
  "syntax-variable": {
    usage: "Identifiers, parameters, and object properties.",
    values: same("#E2E8F0", "#334155"),
    contrast: { on: ["surface-modal", "surface-card"], role: "text" },
  },
  "syntax-operator": {
    usage: "Operators, punctuation, delimiters, and brackets.",
    values: same("#B4B7C5", "#4B5563"),
    contrast: { on: ["surface-modal", "surface-card"], role: "text" },
  },
  "syntax-tag": {
    usage: "HTML/XML/JSX element tags, Markdown headings, and regular expression escapes.",
    values: same("#FDA4AF", "#BE123C"),
    contrast: { on: ["surface-modal", "surface-card"], role: "text" },
  },
  "syntax-attribute": {
    usage: "HTML/JSX attributes, decorators, CSS properties, and markup emphasis.",
    values: same("#FCD34D", "#854D0E"),
    contrast: { on: ["surface-modal", "surface-card"], role: "text" },
  },
};
