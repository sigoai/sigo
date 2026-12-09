// Design tokens for natively drawn pane title bars and divider accent lines (SIGO-529, ADR-0047 decision 2): resolved from
// `@sigo/design-tokens` for the active scheme (never read back from computed styles), in the PaneCard header geometry
// (PaneCard board: `h-8` row with a hairline rule, `pl-3.5` / `pr-2`, `gap-2`, 16px mark, 6px status dot in a 16px glyph box,
// 12px exited glyph, 8px offline ring, `size-6` menu button with a `size-3.5` glyph, `gap-1.5` trailing group; `rounded-panel` card).
import {
  FONT_SANS,
  SPACING_UNIT_PX,
  WEB_RADIUS,
  WEB_TYPE_RAMP,
  modeOf,
  tokenColor,
  type Scheme,
} from "@sigo/design-tokens";
import type { ChromeColor, ChromeTokens } from "@sigo/terminal-renderer/client";

import { statusToken } from "../../ui/status-badge.tsx";

const space = (steps: number) => steps * SPACING_UNIT_PX;

/** Font weights of the Tailwind `font-semibold` / `font-normal` utilities. */
const WEIGHT = { regular: 400, semibold: 600 } as const;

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
      title: { size: body.size, lineHeight: body.lineHeight, weight: WEIGHT.semibold },
      subtitle: { size: body.size, lineHeight: body.lineHeight, weight: WEIGHT.regular },
      caption: { size: caption.size, lineHeight: caption.lineHeight, weight: WEIGHT.regular },
    },
    colors: {
      cardFocused: color("surface-card", scheme),
      card: color("surface-card-dim", scheme),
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
      rule: 1,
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
      dividerLine: 2,
      dragDim: 0.55,
    },
  };
}

/** Scheme currently applied to the document (`.dark` on the root element, see settings/appearance.ts). */
export function documentScheme(root: HTMLElement = document.documentElement): Scheme {
  return root.classList.contains("dark") ? "dark" : "light";
}
