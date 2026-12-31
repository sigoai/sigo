// Surface, text, line, action, and status color tokens.
import { ANDROID, CARD_SCHEME, IOS, IOS_NEEDS_RING, WEB, mix, ref } from "./primitives.ts";
import {
  NOT_ON_ANDROID,
  NOT_ON_WEB,
  STATUS_CONTRAST,
  family,
  iosOnly,
  modes,
  same,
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
        "surface-pane",
        "surface-pane-dim",
        "surface-pane-solo",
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
      "Recessed secondary card surface: settings dialog navigation rail, stale decision cards, and inner wells inside surface-card.",
    avoid:
      "Not for workbench pane cards (use surface-pane and surface-pane-dim) or for dimming content opacity.",
    values: same(CARD_SCHEME.dark.cardDim, CARD_SCHEME.light.cardDim),
  },
  "surface-pane": {
    usage:
      "Focused workbench pane card surface (decision 0138): matches surface-card on dark and steps up to pure white on light so focus reads by background alone without a border or shadow.",
    avoid: "Not for settings panels, dialogs or grouped cards (use surface-card).",
    values: same(CARD_SCHEME.dark.pane, CARD_SCHEME.light.pane),
  },
  "surface-pane-dim": {
    usage:
      "Unfocused workbench pane card surface (decision 0138): recessed toward surface-ground from surface-pane so unfocused panes separate from both the focused pane and the ground without any outline or content dimming.",
    avoid: "Not for dimming content: focus never lowers content opacity.",
    values: same(CARD_SCHEME.dark.paneDim, CARD_SCHEME.light.paneDim),
  },
  "surface-pane-solo": {
    usage:
      "Single-pane workbench card surface (decision 0138): follows surface-pane-dim on dark so a full-window pane stays calm without multi-pane highlight glare, and follows surface-pane (white) on light so a single pane stays clean above surface-ground.",
    avoid:
      "Not for multi-pane disambiguation (use surface-pane and surface-pane-dim) or settings panels (use surface-card).",
    values: same(ref("surface-pane-dim"), ref("surface-pane")),
  },
  "surface-card-plain": {
    usage:
      "Card on a plain (non-grouped) mobile page, e.g. the iOS Inbox handoff card (iOS secondarySystemBackground). Android falls back to card.",
    values: modes(
      [NOT_ON_WEB, NOT_ON_WEB],
      [IOS.dark.card, ref("surface-card-dim")],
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
  "surface-glass-tint": {
    usage:
      "Tint of the native Liquid Glass of small Desktop surfaces that float over content: popover, notice, selection bar (decision 0261).",
    avoid:
      "Not a fill: a color drawn over glass hides it. Not for a window, a pane or a page of text.",
    values: webOnly(
      mix("transparent", ref("surface-popover"), 42),
      mix("transparent", ref("surface-popover"), 34),
    ),
  },
  "surface-glass-tint-field": {
    usage:
      "Tint of the Liquid Glass of a message field that floats over its conversation on Desktop: stronger than surface-glass-tint, because placeholders are quiet (decision 0261).",
    avoid: "Not a fill, and not for a menu or a notice (surface-glass-tint).",
    values: webOnly(
      mix("transparent", ref("surface-popover"), 62),
      mix("transparent", ref("surface-popover"), 45),
    ),
  },
  "surface-modal": {
    usage:
      "Raised surface for dialogs and sheets (web --raised, iOS sheet, Android surface-container-high).",
    values: family("modal"),
  },
  "surface-sidebar": {
    usage: "Sidebar surface (desktop panel).",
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
        "surface-pane",
        "surface-pane-dim",
        "surface-pane-solo",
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
      on: [
        "surface-canvas",
        "surface-card",
        "surface-ground",
        "surface-card-dim",
        "surface-pane",
        "surface-pane-dim",
        "surface-pane-solo",
        "surface-group",
      ],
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
    usage: "Neutral selected-row fill, and the row that is open beside the list on a wide screen.",
    avoid: "Not for hover (fill-hover).",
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
      "Neutral emphasis, the same value as the primary text (decision 0176): links, focus, the selected tab. Never a status.",
    avoid:
      "Not for agent status (use status-*) or destructive actions (use danger). It has no hue, so a link also needs an underline and a selected state also needs a fill or weight.",
    values: family("accent"),
    contrast: {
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
    },
  },
  "fg-on-accent": {
    usage: "Text and icons on an accent fill.",
    values: family("accentForeground"),
    contrast: { on: ["accent"], role: "text" },
  },
  "accent-dim": {
    usage: "Accent tinted fill: selected chip, Android primary-container.",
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
    // Light is a shade darker than status-done: the small +N/-N text must reach 4.5:1 on a hovered row of the light card, and on the phone's grouped page.
    values: { ...same(ref("status-done")), "web-light": "#147A3A", "ios-light": "#147A3A" },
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
    values: { ...same(ref("danger")), "web-light": "#CD2323" },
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
};
