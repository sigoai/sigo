// Design tokens for natively drawn pane title bars and divider accent lines (SIGO-529, ADR-0049 decision 2): resolved from
// `@sigo/design-tokens` for the active scheme (never read back from computed styles), in the PaneCard header geometry
// (PaneCard board: `h-8` row with a hairline rule, `pl-3.5` / `pr-2`, `gap-2`, 16px mark, 6px status dot in a 16px glyph box,
// 12px exited glyph, 8px offline ring, `size-6` menu button with a `size-3.5` glyph, `gap-1.5` trailing group; `rounded-panel` card).
import {
  DRAG_SOURCE_WASH_OPACITY,
  FONT_SANS,
  SPACING_UNIT_PX,
  WEB_FONT_WEIGHT,
  WEB_RADIUS,
  WEB_STROKE,
  WEB_TYPE_RAMP,
  modeOf,
  tokenColor,
  type Scheme,
} from "@sigo/design-tokens";
import type { ChromeColor, ChromeTokens } from "@sigo/terminal-renderer/client";

import { statusToken } from "../../ui/status-badge.tsx";

const space = (steps: number) => steps * SPACING_UNIT_PX;

const channel = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 255);

function color(name: string, scheme: Scheme): ChromeColor {
  const resolved = tokenColor(name, modeOf("web", scheme));
  if (!resolved) return { r: 0, g: 0, b: 0, alpha: 0 };
  return {
    r: channel(resolved.r),
    g: channel(resolved.g),
    b: channel(resolved.b),
    alpha: resolved.alpha,
  };
}

/** Pane chrome tokens for a color scheme. */
export function paneChromeTokens(scheme: Scheme): ChromeTokens {
  const body = WEB_TYPE_RAMP.body;
  const caption = WEB_TYPE_RAMP.caption;
  return {
    fontFamily: FONT_SANS,
    fonts: {
      title: { size: body.size, lineHeight: body.lineHeight, weight: WEB_FONT_WEIGHT.semibold },
      subtitle: { size: body.size, lineHeight: body.lineHeight, weight: WEB_FONT_WEIGHT.regular },
      caption: {
        size: caption.size,
        lineHeight: caption.lineHeight,
        weight: WEB_FONT_WEIGHT.regular,
      },
    },
    colors: {
      cardFocused: color("surface-pane", scheme),
      card: color("surface-pane-dim", scheme),
      cardSolo: color("surface-pane-solo", scheme),
      rule: color("line-hair", scheme),
      title: color("fg", scheme),
      titleMuted: color("fg-muted", scheme),
      subtitle: color("fg-subtle", scheme),
      caption: color("fg-subtle", scheme),
      iconMuted: color("fg-muted", scheme),
      iconStrong: color("fg", scheme),
      menu: color("fg-subtle", scheme),
      attention: color(statusToken("attention"), scheme),
      active: color(statusToken("active"), scheme),
      done: color(statusToken("done"), scheme),
      danger: color("danger", scheme),
      ground: color("surface-ground", scheme),
      offline: color("fg-subtle", scheme),
      divider: color("line-focus", scheme),
    },
    metrics: {
      headerHeight: space(8),
      rule: WEB_STROKE.hairline,
      padStart: space(3.5),
      padEnd: space(2),
      gap: space(2),
      trailingGap: space(1.5),
      icon: space(4),
      statusBox: space(4),
      dot: space(1.5),
      exitedIcon: space(3),
      offlineDot: space(2),
      menuBox: space(6),
      menuIcon: space(3.5),
      radius: WEB_RADIUS.panel,
      dividerLine: WEB_STROKE.accent,
      dragDim: DRAG_SOURCE_WASH_OPACITY,
    },
  };
}
