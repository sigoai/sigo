import { FONT_MONO, FONT_SANS } from "./css.ts";
import { resolveTokenValue, type Mode } from "./modes.ts";
import { CAPSULE_RADIUS, WEB_LAYOUT, WEB_RADIUS, WEB_TYPE_RAMP } from "./rules.ts";
import { COLOR_TOKENS, type ColorToken } from "./semantic.ts";

/**
 * Generated theme artifact for the native macOS desktop shell on NSH (`apps/desktop/theme.json`).
 *
 * Output follows NSH's shadcn `cssVars` format (`{ name, cssVars: { theme, light, dark } }`) so
 * `nsh.json` can reference it via `"theme": "theme.json"` and resolve `dark:`, `hover:`, `focus:`,
 * and semantic color/radius/type utilities natively without JS color resolution.
 */

export interface DesktopThemeArtifact {
  /** Relative to repository root. */
  readonly path: string;
  readonly content: string;
}

/**
 * Standard shadcn/ui variable aliases mapped to Sigo semantic tokens so `nsh/base` primitives
 * (`Dialog`, `Popover`, `Sheet`, `Tabs`, `Command`, `AlertDialog`, `Toast`, `Tooltip`) adopt
 * Sigo's palette in both light and dark modes.
 *
 * Note: `accent` is intentionally left as Sigo's own neutral emphasis token (`COLOR_TOKENS.accent`)
 * rather than overridden to a hover fill.
 */
const SHADCN_ROLE_ALIASES: Readonly<Record<string, string>> = {
  background: "var(--surface-ground)",
  foreground: "var(--fg)",
  card: "var(--surface-card)",
  "card-foreground": "var(--fg-on-card)",
  popover: "var(--surface-popover)",
  "popover-foreground": "var(--fg-on-popover)",
  primary: "var(--fill-primary)",
  "primary-foreground": "var(--fg-on-primary)",
  secondary: "var(--surface-card-dim)",
  "secondary-foreground": "var(--fg)",
  muted: "var(--surface-card-dim)",
  "muted-foreground": "var(--fg-muted)",
  "accent-foreground": "var(--fg-on-accent)",
  destructive: "var(--danger)",
  border: "var(--line)",
  input: "var(--line-input)",
  ring: "var(--line-focus)",
  sidebar: "var(--surface-ground)",
  "sidebar-foreground": "var(--fg)",
  "sidebar-primary": "var(--fill-primary)",
  "sidebar-primary-foreground": "var(--fg-on-primary)",
  "sidebar-accent": "var(--fill-selected)",
  "sidebar-accent-foreground": "var(--fg)",
  "sidebar-border": "var(--line-hair)",
  "sidebar-ring": "var(--line-focus)",
};

/** NSH colors code by its own role names; these two make code in a reply look as on the web. */
const CODE_ROLE_ALIASES: Readonly<Record<string, string>> = {
  "syntax-title": "var(--syntax-function)",
  "syntax-attribute": "var(--syntax-variable)",
};

/**
 * NSH sets Chinese wider when PingFang is named: it then loses the spacing macOS gives its own fallback, which is the
 * one browsers use.
 */
const DESKTOP_FONT_SANS = FONT_SANS.replace('"PingFang SC", ', "");

function colorVars(mode: Mode): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const [name, token] of Object.entries(
    COLOR_TOKENS as Readonly<Record<string, ColorToken>>,
  )) {
    const value = resolveTokenValue(token.values[mode]);
    if (value !== undefined) vars[name] = value;
  }
  for (const [alias, ref] of Object.entries({ ...SHADCN_ROLE_ALIASES, ...CODE_ROLE_ALIASES })) {
    vars[alias] = ref;
  }
  return vars;
}

function themeVars(): Record<string, string> {
  const vars: Record<string, string> = {
    radius: `${WEB_RADIUS.card}px`,
  };
  for (const [name, px] of Object.entries(WEB_RADIUS)) {
    vars[`radius-${name}`] = `${px}px`;
  }
  vars["radius-capsule"] = CAPSULE_RADIUS;
  vars["font-sans"] = DESKTOP_FONT_SANS;
  vars["font-mono"] = FONT_MONO;
  for (const [step, metrics] of Object.entries(WEB_TYPE_RAMP)) {
    vars[`text-${step}`] = `${metrics.size}px`;
    vars[`text-${step}--line-height`] = `${metrics.lineHeight}px`;
  }
  for (const [name, px] of Object.entries(WEB_LAYOUT)) {
    vars[`spacing-${name}`] = `${px}px`;
  }
  return vars;
}

export function renderDesktopThemeJson(): string {
  const document = {
    name: "Sigo",
    cssVars: {
      theme: themeVars(),
      light: colorVars("web-light"),
      dark: colorVars("web-dark"),
    },
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

export function renderDesktopThemeArtifact(): DesktopThemeArtifact {
  return {
    path: "apps/desktop/theme.json",
    content: renderDesktopThemeJson(),
  };
}
