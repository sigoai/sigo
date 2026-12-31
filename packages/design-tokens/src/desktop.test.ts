import { describe, expect, it } from "vitest";

import {
  COLOR_TOKENS,
  WEB_LAYOUT,
  WEB_RADIUS,
  WEB_TYPE_RAMP,
  renderDesktopThemeArtifact,
  renderDesktopThemeJson,
  resolveTokenValue,
} from "./index.ts";

interface DesktopThemeDocument {
  readonly name: string;
  readonly cssVars: {
    readonly theme: Record<string, string>;
    readonly light: Record<string, string>;
    readonly dark: Record<string, string>;
  };
}

describe("desktop NSH theme.json generation", () => {
  it("emits shadcn cssVars with theme, light, and dark sections", () => {
    const parsed = JSON.parse(renderDesktopThemeJson()) as DesktopThemeDocument;
    expect(parsed.name).toBe("Sigo");
    expect(parsed.cssVars.theme).toBeTypeOf("object");
    expect(parsed.cssVars.light).toBeTypeOf("object");
    expect(parsed.cssVars.dark).toBeTypeOf("object");
  });

  it("includes every web-light and web-dark semantic color token", () => {
    const parsed = JSON.parse(renderDesktopThemeJson()) as DesktopThemeDocument;
    const expectedLight: Record<string, string> = {};
    const expectedDark: Record<string, string> = {};
    for (const [name, token] of Object.entries(COLOR_TOKENS)) {
      const light = resolveTokenValue(token.values["web-light"]);
      const dark = resolveTokenValue(token.values["web-dark"]);
      if (light !== undefined) expectedLight[name] = light;
      if (dark !== undefined) expectedDark[name] = dark;
    }
    for (const [role, color] of [
      ["syntax-title", "var(--syntax-function)"],
      ["syntax-attribute", "var(--syntax-variable)"],
    ] as const)
      expectedLight[role] = expectedDark[role] = color;
    expect(parsed.cssVars.light).toMatchObject(expectedLight);
    expect(parsed.cssVars.dark).toMatchObject(expectedDark);
  });

  it("maps standard shadcn roles to Sigo semantic tokens in both light and dark", () => {
    const parsed = JSON.parse(renderDesktopThemeJson()) as DesktopThemeDocument;
    const expectedMappings: Readonly<Record<string, string>> = {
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

    for (const scheme of ["light", "dark"] as const) {
      for (const [key, expected] of Object.entries(expectedMappings)) {
        expect(parsed.cssVars[scheme][key], `${scheme}.${key}`).toBe(expected);
      }
    }
  });

  it("emits concentric radii, typography ramp, fonts, and layout spacing in cssVars.theme", () => {
    const parsed = JSON.parse(renderDesktopThemeJson()) as DesktopThemeDocument;
    const { theme } = parsed.cssVars;

    expect(theme.radius).toBe(`${WEB_RADIUS.card}px`);
    for (const [name, px] of Object.entries(WEB_RADIUS)) {
      expect(theme[`radius-${name}`]).toBe(`${px}px`);
    }
    expect(theme["radius-capsule"]).toBe("9999px");

    expect(theme["font-sans"]).toContain("SF Pro Text");
    expect(theme["font-mono"]).toContain("JetBrains Mono");

    for (const [step, metrics] of Object.entries(WEB_TYPE_RAMP)) {
      expect(theme[`text-${step}`]).toBe(`${metrics.size}px`);
      expect(theme[`text-${step}--line-height`]).toBe(`${metrics.lineHeight}px`);
    }

    for (const [name, px] of Object.entries(WEB_LAYOUT)) {
      expect(theme[`spacing-${name}`]).toBe(`${px}px`);
    }
  });

  it("targets apps/desktop/theme.json", () => {
    const artifact = renderDesktopThemeArtifact();
    expect(artifact.path).toBe("apps/desktop/theme.json");
    expect(artifact.content).toBe(renderDesktopThemeJson());
  });
});
