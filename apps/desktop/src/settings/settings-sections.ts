import type { PaletteItem } from "@sigo/commands";

import type { IconName } from "../ui/index.ts";

/**
 * Canonical ten-section Desktop Settings navigation model (Decision 0158).
 *
 * Sections 1..7 (`general`, `appearance`, `shortcuts`, `terminal`, `computer`, `updates`,
 * `account`) are implemented in `SIGO-1119`. Sections 8..10 (`plan`, `models`, `tokens`) expose
 * clean page slots for `SIGO-1120`.
 */
export const DESKTOP_SETTINGS_SECTIONS = [
  "general",
  "appearance",
  "shortcuts",
  "terminal",
  "computer",
  "updates",
  "account",
  "plan",
  "models",
  "tokens",
] as const;

export type DesktopSettingsSection = (typeof DESKTOP_SETTINGS_SECTIONS)[number];

export interface SettingsNavItemDescriptor {
  readonly id: Exclude<DesktopSettingsSection, "account">;
  readonly label: string;
  readonly icon: IconName;
  readonly requiresSignIn?: boolean;
}

/**
 * Ordered left-rail navigation items below the top Account card (`DeskSettingsNav.dc.html`,
 * Decision 0158). `Personal access tokens` is hidden while signed out.
 */
export const DESKTOP_SETTINGS_NAV_ITEMS: readonly SettingsNavItemDescriptor[] = [
  { id: "general", label: "General", icon: "sliders-horizontal" },
  { id: "shortcuts", label: "Shortcuts", icon: "keyboard" },
  { id: "terminal", label: "Terminal", icon: "terminal" },
  { id: "computer", label: "This computer", icon: "laptop" },
  { id: "updates", label: "Updates", icon: "refresh-cw" },
  { id: "appearance", label: "Appearance", icon: "sun" },
  { id: "plan", label: "Plan and usage", icon: "sparkles" },
  { id: "models", label: "Models", icon: "bot" },
  { id: "tokens", label: "Personal access tokens", icon: "key", requiresSignIn: true },
];

export const DESKTOP_SETTINGS_SECTION_TITLES: Readonly<Record<DesktopSettingsSection, string>> = {
  general: "General",
  appearance: "Appearance",
  shortcuts: "Shortcuts",
  terminal: "Terminal",
  computer: "This computer",
  updates: "Updates",
  account: "Account and devices",
  plan: "Plan and usage",
  models: "Models",
  tokens: "Personal access tokens",
};

/** Primary Command ID for Command palette Settings page entries (`SIGO-739`, `SIGO-1119`). */
export const OPEN_SETTINGS_PAGE_COMMAND = "open-settings-page";

/**
 * Normalizes a requested section id (including legacy `"keyboard"` from `@sigo/keymap`) into a
 * valid `DesktopSettingsSection`. Falls back to `"general"` when unknown or unavailable.
 */
export function normalizeDesktopSettingsSection(
  raw: string | undefined | null,
  signedIn = true,
): DesktopSettingsSection {
  const trimmed = (raw ?? "").trim().toLowerCase();
  if (trimmed === "keyboard") return "shortcuts";
  if (trimmed === "tokens" && !signedIn) return "account";
  for (const section of DESKTOP_SETTINGS_SECTIONS) {
    if (section === trimmed) return section;
  }
  return "general";
}

/** Returns visible left-rail items for the current sign-in state. */
export function visibleSettingsNavItems(signedIn: boolean): readonly SettingsNavItemDescriptor[] {
  return DESKTOP_SETTINGS_NAV_ITEMS.filter((item) => signedIn || !item.requiresSignIn);
}

/**
 * Builds Command palette `settings-page` items (`open-settings-page`) pointing at the native
 * Desktop Settings dialog sections (`Decision 0158`).
 */
export function buildDesktopSettingsPaletteItems(signedIn: boolean): readonly PaletteItem[] {
  const sections: DesktopSettingsSection[] = [
    "general",
    "appearance",
    "shortcuts",
    "terminal",
    "computer",
    "updates",
    "account",
    "plan",
    "models",
    ...(signedIn ? (["tokens"] as const) : []),
  ];
  return sections.map((section) => ({
    ref: { kind: "settings-page", pageId: section },
    title: DESKTOP_SETTINGS_SECTION_TITLES[section],
    subtitle: "Settings",
    searchTerms: ["Settings", section],
    primaryCommand: OPEN_SETTINGS_PAGE_COMMAND,
    enterable: false,
  }));
}
