import { TERMINAL_SCHEME_NAMES } from "@sigo/design-tokens";
import { useSyncExternalStore } from "react";
import { z } from "zod";

// Appearance preferences (DeskAppearance board): theme, density, and terminal font, size, and color scheme.
// Stored in local localStorage and written to the root element: theme resolves to the `.dark` class (the token
// dark-mode scope), and density writes `data-density` (the `[data-density="compact"]` token scope). Defaults to
// follow system and comfortable; terminal defaults to JetBrains Mono, 14px, follow theme. The three terminal
// settings are read only by the terminal view, not written to the root element.
// `public/appearance-boot.js` pre-applies the same rules before the bundle loads; update it together with keys or rules here.

const STORAGE_KEY = "sigo:appearance";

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

function parseStored(stored: string | null): Appearance {
  if (stored === null) return DEFAULT_APPEARANCE;
  try {
    const parsed = appearanceSchema.safeParse(JSON.parse(stored));
    return parsed.success ? parsed.data : DEFAULT_APPEARANCE;
  } catch {
    // Stored value is not valid JSON: fall back to defaults and overwrite on next save.
    return DEFAULT_APPEARANCE;
  }
}

function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    // Storage unavailable (e.g. private browsing): apply within this page only.
    return null;
  }
}

let snapshot: { stored: string | null; value: Appearance } | undefined;
let memory: Appearance | undefined;

/** Current appearance preferences; returns the same object reference for unchanged storage (required by useSyncExternalStore). */
export function readAppearance(): Appearance {
  if (memory) return memory;
  const stored = readStored();
  if (snapshot?.stored !== stored) snapshot = { stored, value: parseStored(stored) };
  return snapshot.value;
}

const listeners = new Set<() => void>();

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

/** Writes appearance attributes onto the root element: `.dark` and `data-density`. */
export function applyAppearance(root: HTMLElement = document.documentElement) {
  const { density } = readAppearance();
  root.classList.toggle("dark", resolvedTheme() === "dark");
  if (density === "compact") root.dataset.density = "compact";
  else delete root.dataset.density;
}

function notify() {
  applyAppearance();
  for (const listener of listeners) listener();
}

export function saveAppearance(change: Partial<Appearance>) {
  const next = { ...readAppearance(), ...change };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    memory = undefined;
  } catch {
    // Storage unavailable: apply within this page session and revert to defaults on reopen.
    memory = next;
  }
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let stopAppearance: (() => void) | undefined;

function onStorage(event: StorageEvent) {
  if (event.key === STORAGE_KEY) notify();
}

/**
 * Call at startup: applies appearance to the root element immediately, then follows system scheme changes and
 * updates from other windows (desktop settings and workbench share the same origin). Idempotent: returns the same cleanup function.
 */
export function startAppearance(): () => void {
  applyAppearance();
  if (stopAppearance) return stopAppearance;
  const query = darkQuery();
  window.addEventListener("storage", onStorage);
  query?.addEventListener("change", notify);
  const stop = () => {
    window.removeEventListener("storage", onStorage);
    query?.removeEventListener("change", notify);
    if (stopAppearance === stop) stopAppearance = undefined;
  };
  stopAppearance = stop;
  return stop;
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribe, readAppearance);
}

/** Effective color scheme currently active (tracks system changes when set to follow system). */
export function useResolvedTheme(): ResolvedTheme {
  return useSyncExternalStore(subscribe, () => resolvedTheme(readAppearance().theme));
}
