// Control, overlay, switch, and code syntax color tokens.
import {
  CARD_SCHEME,
  IOS,
  MOBILE_FILLS,
  WEB,
  WEB_FILLS,
  foregroundWash,
  mix,
  ref,
} from "./primitives.ts";
import {
  modes,
  same,
  webOnly,
  type ColorToken,
  type ControlColorTokenName,
} from "./semantic-helpers.ts";

export const CONTROL_TOKENS: Readonly<Record<ControlColorTokenName, ColorToken>> = {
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
  "surface-group": {
    usage:
      "Grouped settings section inside a surface-card panel (Bot settings, Settings pages): light is a white card above the off-white panel, dark is one step lighter than the card.",
    avoid: "Not for pane cards or the chat canvas: those use surface-card.",
    values: webOnly(WEB.dark.group, WEB.light.group),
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
