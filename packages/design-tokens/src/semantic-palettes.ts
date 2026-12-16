// iOS material, keycap, terminal canvas, Space tile, Bot dot, and Space label semantic color tokens.
import { IOS, TERMINAL } from "./primitives.ts";
import {
  NOT_ON_WEB,
  botDots,
  iosOnly,
  labelDot,
  modes,
  same,
  tileFill,
  tileForeground,
  type ColorToken,
  type PaletteColorTokenName,
} from "./semantic-helpers.ts";

export const PALETTE_TOKENS: Readonly<Record<PaletteColorTokenName, ColorToken>> = {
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
