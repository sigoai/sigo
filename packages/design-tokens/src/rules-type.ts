// Type ramps, font weights, stroke widths, and px-to-rem conversion for both shells.

export interface TypeStep {
  /** px. Web output converts to rem (following browser font size setting); mobile writes px as-is. */
  readonly size: number;
  readonly lineHeight: number;
  readonly usage: string;
}

/**
 * Web type ramp of the interface: one token for each size, named by role (decision 0217). `body` (13px) is the base.
 * Desktop takes the same steps in px (`desktop.ts`).
 */
export const WEB_TYPE_RAMP = {
  caption: {
    size: 11,
    lineHeight: 16,
    usage:
      "Counts, badges, key caps and initials only. Never a sentence, a name or a time; nothing is smaller.",
  },
  label: {
    size: 12,
    lineHeight: 16,
    usage:
      "Identifiers, labels, dates, buttons, tabs, descriptions and other secondary text. Text that wraps takes an 18px line (`leading-4.5`).",
  },
  body: {
    size: 13,
    lineHeight: 18,
    usage:
      "Default UI text, also of an element that names no size: card titles, menus, table rows, navigation, large buttons.",
  },
  "body-lg": {
    size: 14,
    lineHeight: 20,
    usage: "List row titles, form and dialog body copy, paragraphs.",
  },
  "body-xl": {
    size: 15,
    lineHeight: 24,
    usage:
      "Chat reading column: session Chat and Bot chat messages and their composer text (ChatThread, DeskBotChat).",
  },
  title: {
    size: 16,
    lineHeight: 22,
    usage: "Card, dialog and section titles.",
  },
  "title-lg": {
    size: 18,
    lineHeight: 24,
    usage: "Page header titles.",
  },
  headline: {
    size: 22,
    lineHeight: 28,
    usage: "Page headlines (settings and pairing pages).",
  },
  "display-sm": {
    size: 24,
    lineHeight: 32,
    usage: "Large numeric figures.",
  },
  display: {
    size: 30,
    lineHeight: 36,
    usage: "Overview hero numbers.",
  },
  "display-lg": {
    size: 36,
    lineHeight: 44,
    usage: "The single primary figure of a screen.",
  },
  "verification-code": {
    size: 40,
    lineHeight: 48,
    usage: "The code compared across devices in DeskDeviceRequest (decision 0268).",
  },
} as const;

/**
 * Web type ramp of long text that people write and read: Documents, and code blocks in any prose. It is apart from
 * `WEB_TYPE_RAMP`, which sizes the interface. Emitted as `--text-<name>`, and not to Desktop.
 */
export const WEB_PROSE_RAMP = {
  "prose-code": {
    size: 13,
    lineHeight: 20,
    usage: "Code blocks in Documents, Markdown files and replies.",
  },
  prose: {
    size: 15,
    lineHeight: 26,
    usage: "Document body text.",
  },
  "prose-h3": {
    size: 16,
    lineHeight: 24,
    usage: "Document heading 3.",
  },
  "prose-h2": {
    size: 20,
    lineHeight: 28,
    usage: "Document heading 2.",
  },
  "prose-h1": {
    size: 24,
    lineHeight: 32,
    usage: "Document heading 1.",
  },
  "prose-title": {
    size: 32,
    lineHeight: 40,
    usage: "Document title.",
  },
} as const;

/**
 * Web font weights: values of the Tailwind `font-normal` / `font-semibold` utilities, for text drawn outside CSS
 * (natively drawn pane title bars, SIGO-529).
 */
export const WEB_FONT_WEIGHT = { regular: 400, semibold: 600 } as const;

/**
 * Web stroke widths (px) for lines drawn outside CSS: `hairline` is the `line-hair` rule under the pane header,
 * `accent` the divider accent line (`.layout-divider::after`, 2px down the center of the gap).
 */
export const WEB_STROKE = { hairline: 1, accent: 2 } as const;

/** Opacity of the `surface-ground` wash over a dragged pane (decision 0082). */
export const DRAG_SOURCE_WASH_OPACITY = 0.55;

/** Convert px to rem for web output. The root keeps the browser's font size, 16px by default (decision 0217). */
export function webRem(px: number): string {
  return `${px / 16}rem`;
}

/**
 * Mobile type ramp: semantic names match across platforms, values project per OS.
 * - ios: Apple text styles (caption1 12/16, footnote 13/18, subheadline 15/20, headline 17/22,
 *   title3 20/25, title2 22/28, title1 28/34, largeTitle 34/41). caption2 11/13 and callout 16/21
 *   have no direct semantic counterpart and only appear sporadically on boards. `caption-sm` is the tab bar item label (UITabBarItem 10pt),
 *   and `keycap` is the monospace glyph on the terminal key bar (not named key to avoid confusion with color slot fill-key) (IOSTerminal board 14px); neither is an Apple text style.
 * - android: Material 3 type scale (labelSmall 11/16, bodySmall 12/16, bodyMedium 14/20,
 *   titleMedium 16/24, titleLarge 22/28, headlineSmall 24/32, headlineMedium 28/36,
 *   headlineLarge 32/40, displaySmall 36/44).
 */
export const MOBILE_TYPE_RAMP = {
  ios: {
    "caption-sm": {
      size: 10,
      lineHeight: 12,
      usage: "Tab bar item labels (UITabBarItem 10pt, IOSInbox floating tab bar).",
    },
    caption: {
      size: 12,
      lineHeight: 16,
      usage: "caption1: footnotes, table column headers, badges and tags.",
    },
    label: {
      size: 13,
      lineHeight: 18,
      usage: "footnote: secondary labels, meta lines, section headers, small buttons.",
    },
    keycap: {
      size: 14,
      lineHeight: 18,
      usage: "Terminal key-bar glyphs, monospace (IOSTerminal key caps).",
    },
    body: {
      size: 15,
      lineHeight: 20,
      usage: "subheadline: default UI text, list row subtitles, inputs.",
    },
    callout: {
      size: 16,
      lineHeight: 21,
      usage: "callout: emphasized single-line card text (IOSInbox handoff card).",
    },
    title: {
      size: 17,
      lineHeight: 22,
      usage: "headline / body: list row titles, sheet and card titles.",
    },
    "title-lg": {
      size: 20,
      lineHeight: 25,
      usage: "title3: screen-header titles and prominent in-card figures.",
    },
    headline: {
      size: 22,
      lineHeight: 28,
      usage: "title2: page headlines.",
    },
    "display-sm": {
      size: 28,
      lineHeight: 34,
      usage: "title1: large figures.",
    },
    display: {
      size: 34,
      lineHeight: 41,
      usage: "largeTitle: navigation large titles.",
    },
    "display-lg": {
      size: 34,
      lineHeight: 41,
      usage: "largeTitle: the single primary figure of a screen (no larger Apple style).",
    },
  },
  android: {
    "caption-sm": {
      size: 11,
      lineHeight: 16,
      usage: "labelSmall: the smallest M3 step; Android has no 10sp tab label.",
    },
    caption: {
      size: 11,
      lineHeight: 16,
      usage: "labelSmall: footnotes, badges and tags.",
    },
    label: {
      size: 12,
      lineHeight: 16,
      usage: "bodySmall: secondary labels, meta lines, small buttons.",
    },
    keycap: {
      size: 14,
      lineHeight: 20,
      usage: "bodyMedium: terminal key-bar glyphs, monospace.",
    },
    body: {
      size: 14,
      lineHeight: 20,
      usage: "bodyMedium: default UI text, list row supporting text, inputs.",
    },
    callout: {
      size: 16,
      lineHeight: 24,
      usage: "bodyLarge: emphasized single-line card text.",
    },
    title: {
      size: 16,
      lineHeight: 24,
      usage: "titleMedium: list row titles, sheet and card titles.",
    },
    "title-lg": {
      size: 22,
      lineHeight: 28,
      usage: "titleLarge: top app bar titles.",
    },
    headline: {
      size: 24,
      lineHeight: 32,
      usage: "headlineSmall: page headlines.",
    },
    "display-sm": {
      size: 28,
      lineHeight: 36,
      usage: "headlineMedium: large figures.",
    },
    display: {
      size: 32,
      lineHeight: 40,
      usage: "headlineLarge: hero numbers.",
    },
    "display-lg": {
      size: 36,
      lineHeight: 44,
      usage: "displaySmall: the single primary figure of a screen.",
    },
  },
} as const;
