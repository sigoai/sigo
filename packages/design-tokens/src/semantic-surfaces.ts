// Surface, action, status, terminal, tile, bot, and label color tokens.
import {
  ANDROID,
  CARD_SCHEME,
  IOS,
  IOS_NEEDS_RING,
  TERMINAL,
  WEB,
  mix,
  ref,
} from "./primitives.ts";
import {
  NOT_ON_ANDROID,
  NOT_ON_WEB,
  STATUS_CONTRAST,
  botDots,
  family,
  iosOnly,
  labelDot,
  modes,
  same,
  tileFill,
  tileForeground,
  webOnly,
  type ColorToken,
  type SurfaceColorTokenName,
} from "./semantic-helpers.ts";

export const SURFACE_TOKENS: Readonly<Record<SurfaceColorTokenName, ColorToken>> = {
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
        "surface-group",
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
      on: [
        "surface-canvas",
        "surface-card",
        "surface-card-dim",
        "fill-segment-on",
        "surface-group",
      ],
      role: "text",
    },
  },
  "fg-subtle": {
    usage: "Tertiary text and idle status. Never for essential information.",
    avoid: "Not for essential information or body text.",
    values: family("text3"),
    contrast: {
      on: ["surface-canvas", "surface-card", "surface-ground", "surface-card-dim", "surface-group"],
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
    // Web light is a shade darker than status-done: the small mono +N/-N text must reach 4.5:1 on a hovered row of the light card.
    values: modes(
      [ref("status-done"), "#147A3A"],
      [ref("status-done"), ref("status-done")],
      [ref("status-done"), ref("status-done")],
    ),
    contrast: STATUS_CONTRAST,
  },
  "fill-diff-added": {
    usage: "Tint behind an added line in a unified diff.",
    values: same(mix("transparent", ref("status-done"), 14)),
  },
  "fg-diff-removed": {
    usage:
      "Removed lines and the −N count in the read-only changes view. Follows danger, but a removed line is not an error.",
    // Web light is a shade darker than danger: the small mono +N/-N text must reach 4.5:1 on a hovered row of the light card.
    values: modes(
      [ref("danger"), "#CD2323"],
      [ref("danger"), ref("danger")],
      [ref("danger"), ref("danger")],
    ),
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
};
