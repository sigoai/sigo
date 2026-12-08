import { TERMINAL_SCHEME_NAMES } from "@sigo/design-tokens";
import { createPersistedStore, createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

// Appearance preferences (DeskAppearance board): theme, density, and terminal font, size, and color scheme.
// Stored in local localStorage and written to the root element: theme resolves to the `.dark` class (the token
// dark-mode scope), and density writes `data-density` (the `[data-density="compact"]` token scope). Defaults to
// follow system and comfortable; terminal defaults to JetBrains Mono, 14px, follow theme. The three terminal
// settings are read only by the terminal view, not written to the root element.
// `public/appearance-boot.js` pre-applies the same rules before the bundle loads; update it together with keys or rules here.

export const themePreferenceSchema = z.enum(["system", "dark", "light"]);
export const densitySchema = z.enum(["comfortable", "compact"]);
/** Terminal font: JetBrains Mono is bundled; SF Mono and Berkeley Mono are selectable only when installed locally. */
export const terminalFontSchema = z.enum(["jetbrains-mono", "sf-mono", "berkeley-mono"]);
export const terminalSchemeSchema = z.enum(TERMINAL_SCHEME_NAMES);
/** Terminal font size range (px). */
export const TERMINAL_FONT_SIZE = { min: 10, max: 20, default: 14 } as const;
export const terminalFontSizeSchema = z
  .number()
  .int()
  .min(TERMINAL_FONT_SIZE.min)
  .max(TERMINAL_FONT_SIZE.max);

const appearanceSchema = z.object({
  theme: themePreferenceSchema.catch("system"),
  density: densitySchema.catch("comfortable"),
  terminalFont: terminalFontSchema.catch("jetbrains-mono"),
  terminalFontSize: terminalFontSizeSchema.catch(TERMINAL_FONT_SIZE.default),
  terminalScheme: terminalSchemeSchema.catch("theme"),
});

export type Appearance = z.infer<typeof appearanceSchema>;
export type ThemePreference = z.infer<typeof themePreferenceSchema>;
export type Density = z.infer<typeof densitySchema>;
export type TerminalFont = z.infer<typeof terminalFontSchema>;
export type TerminalSchemePreference = z.infer<typeof terminalSchemeSchema>;
/** Resolved light or dark color scheme from the theme preference. */
export type ResolvedTheme = "dark" | "light";

const DEFAULT_APPEARANCE: Appearance = {
  theme: "system",
  density: "comfortable",
  terminalFont: "jetbrains-mono",
  terminalFontSize: TERMINAL_FONT_SIZE.default,
  terminalScheme: "theme",
};

const appearanceStore = createPersistedStore({
  key: { name: "sigo:appearance", medium: "localStorage", retention: "device" },
  schema: appearanceSchema,
  storage: localPreferenceStorage,
  defaultValue: DEFAULT_APPEARANCE,
  register: true,
});

export function readAppearance(): Appearance {
  return appearanceStore.getState();
}

/** System color-scheme media query; read lazily so importing this module does not require a DOM environment. */
function darkQuery(): MediaQueryList | undefined {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
  return window.matchMedia("(prefers-color-scheme: dark)");
}

/** Resolves a theme preference to the effective dark or light scheme. */
export function resolvedTheme(theme: ThemePreference = readAppearance().theme): ResolvedTheme {
  if (theme !== "system") return theme;
  return darkQuery()?.matches === false ? "light" : "dark";
}

const systemThemeStore = createStore(() => resolvedTheme("system"), { register: true });

/** Writes appearance attributes onto the root element: `.dark` and `data-density`. */
export function applyAppearance(root: HTMLElement = document.documentElement) {
  const { density } = readAppearance();
  root.classList.toggle("dark", resolvedTheme() === "dark");
  if (density === "compact") root.dataset.density = "compact";
  else delete root.dataset.density;
}

export function saveAppearance(change: Partial<Appearance>) {
  try {
    appearanceStore.update((current) => ({ ...current, ...change }));
  } catch {
    // Keep the previously saved appearance when storage rejects the update.
  }
}

let stopAppearance: (() => void) | undefined;

/** Apply the stored appearance during startup and track system and cross-window changes. */
export function startAppearance(): () => void {
  if (stopAppearance) return stopAppearance;
  appearanceStore.rehydrate();
  const query = darkQuery();
  const changeSystemTheme = () => {
    systemThemeStore.setState(query?.matches === false ? "light" : "dark");
    applyAppearance();
  };
  changeSystemTheme();
  const unsubscribe = appearanceStore.subscribe(() => applyAppearance());
  query?.addEventListener("change", changeSystemTheme);
  const stop = () => {
    unsubscribe();
    query?.removeEventListener("change", changeSystemTheme);
    if (stopAppearance === stop) stopAppearance = undefined;
  };
  stopAppearance = stop;
  return stop;
}

export function useAppearance(): Appearance {
  return useStore(appearanceStore, (appearance) => appearance);
}

/** Effective color scheme currently active (tracks system changes when set to follow system). */
export function useResolvedTheme(): ResolvedTheme {
  const theme = useStore(appearanceStore, (appearance) => appearance.theme);
  return useStore(systemThemeStore, (system) => (theme === "system" ? system : theme));
}
