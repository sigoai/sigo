import type { PaletteItem } from "@sigo/commands";

import type { IconName } from "../ui/index.ts";

/** Desktop Settings pages in window order (Decision 0167). Those after `account` open inside it. */
export const DESKTOP_SETTINGS_SECTIONS = [
  "general",
  "appearance",
  "keyboard",
  "models",
  "account",
  "plan",
  "tokens",
] as const;

export type DesktopSettingsSection = (typeof DESKTOP_SETTINGS_SECTIONS)[number];

/** Old names that links and commands still use, and the page that holds those rows now. */
const SECTION_ALIASES: Readonly<Record<string, DesktopSettingsSection>> = {
  computer: "general",
  updates: "general",
  notifications: "general",
  terminal: "appearance",
  shortcuts: "keyboard",
};

export interface SettingsNavItemDescriptor {
  readonly id: "general" | "appearance" | "keyboard" | "models";
  readonly label: string;
  readonly icon: IconName;
}

/** What the app does, at the top of the sidebar. Your account sits at the bottom. */
export const DESKTOP_SETTINGS_NAV_ITEMS: readonly SettingsNavItemDescriptor[] = [
  { id: "general", label: "General", icon: "sliders-horizontal" },
  { id: "appearance", label: "Appearance", icon: "sun" },
  { id: "keyboard", label: "Keyboard", icon: "keyboard" },
  { id: "models", label: "Models", icon: "bot" },
];

export const DESKTOP_SETTINGS_SECTION_TITLES: Readonly<Record<DesktopSettingsSection, string>> = {
  general: "General",
  appearance: "Appearance",
  keyboard: "Keyboard",
  models: "Models",
  account: "Account",
  plan: "Plan",
  tokens: "Personal access tokens",
};

/** Words that find a page by what is on it. */
const SECTION_SEARCH_TERMS: Partial<Record<DesktopSettingsSection, readonly string[]>> = {
  general: ["This computer", "Updates", "Notifications"],
  appearance: ["Theme", "Terminal", "Font"],
  keyboard: ["Shortcuts", "Terminal"],
  account: ["Devices", "Sign in"],
};

/** Primary Command ID for Command palette Settings page entries (`SIGO-739`, `SIGO-1119`). */
export const OPEN_SETTINGS_PAGE_COMMAND = "open-settings-page";

/** The page a page opened from: the header shows a back button to it. */
export function parentSettingsSection(
  section: DesktopSettingsSection,
): DesktopSettingsSection | undefined {
  return section === "plan" || section === "tokens" ? "account" : undefined;
}

/** Resolves a requested section id or alias. Unknown or unavailable ids open General. */
export function normalizeDesktopSettingsSection(
  raw: string | undefined | null,
  signedIn = true,
): DesktopSettingsSection {
  const trimmed = (raw ?? "").trim().toLowerCase();
  const alias = SECTION_ALIASES[trimmed];
  if (alias) return alias;
  if (trimmed === "tokens" && !signedIn) return "account";
  for (const section of DESKTOP_SETTINGS_SECTIONS) {
    if (section === trimmed) return section;
  }
  return "general";
}

/** Command palette entries (`open-settings-page`), one per available page. */
export function buildDesktopSettingsPaletteItems(signedIn: boolean): readonly PaletteItem[] {
  return DESKTOP_SETTINGS_SECTIONS.filter((section) => signedIn || section !== "tokens").map(
    (section) => ({
      ref: { kind: "settings-page", pageId: section },
      title: DESKTOP_SETTINGS_SECTION_TITLES[section],
      subtitle: "Settings",
      searchTerms: ["Settings", section, ...(SECTION_SEARCH_TERMS[section] ?? [])],
      primaryCommand: OPEN_SETTINGS_PAGE_COMMAND,
      enterable: false,
    }),
  );
}
