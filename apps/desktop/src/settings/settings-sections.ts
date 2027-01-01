import type { PaletteItem } from "@sigo/commands";

import type { IconName } from "../ui/index.ts";

/** Desktop Settings pages in window order (Decision 0268). Those after `account` open inside another. */
export const DESKTOP_SETTINGS_SECTIONS = [
  "general",
  "appearance",
  "keyboard",
  "devices",
  "models",
  "connectors",
  "account",
  "plan",
  "add-phone",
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
  readonly id: "general" | "appearance" | "keyboard" | "devices" | "models" | "connectors";
  readonly label: string;
  readonly icon: IconName;
}

/** What the app does, at the top of the sidebar. Your account sits at the bottom. */
export const DESKTOP_SETTINGS_NAV_ITEMS: readonly SettingsNavItemDescriptor[] = [
  { id: "general", label: "General", icon: "sliders-horizontal" },
  { id: "appearance", label: "Appearance", icon: "sun" },
  { id: "keyboard", label: "Keyboard", icon: "keyboard" },
  { id: "devices", label: "Devices", icon: "monitor-smartphone" },
  { id: "models", label: "Models", icon: "bot" },
  { id: "connectors", label: "Connectors", icon: "plug" },
];

export const DESKTOP_SETTINGS_SECTION_TITLES: Readonly<Record<DesktopSettingsSection, string>> = {
  general: "General",
  appearance: "Appearance",
  keyboard: "Keyboard",
  devices: "Devices",
  models: "Models",
  connectors: "Connectors",
  account: "Account",
  plan: "Plan",
  "add-phone": "Add phone",
  tokens: "Personal access tokens",
};

/** Words that find a page by what is on it. */
const SECTION_SEARCH_TERMS: Partial<Record<DesktopSettingsSection, readonly string[]>> = {
  general: ["This computer", "Updates", "Notifications"],
  appearance: ["Theme", "Terminal", "Font"],
  keyboard: ["Shortcuts", "Terminal"],
  connectors: ["Services", "GitHub", "Linear"],
  account: ["Sign in"],
  devices: ["Computers", "Phones"],
};

/** Primary Command ID for Command palette Settings page entries (`SIGO-739`, `SIGO-1119`). */
export const OPEN_SETTINGS_PAGE_COMMAND = "open-settings-page";

const PARENT_SECTIONS: Partial<Record<DesktopSettingsSection, DesktopSettingsSection>> = {
  plan: "account",
  tokens: "account",
  "add-phone": "devices",
};

/** The sidebar item that holds a page, however deep it is. */
export function topSettingsSection(section: DesktopSettingsSection): DesktopSettingsSection {
  const parent = PARENT_SECTIONS[section];
  return parent ? topSettingsSection(parent) : section;
}

/** Add phone signs you in on its own page, so it is not one of these. */
function needsSignIn(section: string): boolean {
  return section === "devices" || section === "tokens";
}

/** Resolves a requested section id or alias. Unknown or unavailable ids open General. */
export function normalizeDesktopSettingsSection(
  raw: string | undefined | null,
  signedIn = true,
): DesktopSettingsSection {
  const trimmed = (raw ?? "").trim().toLowerCase();
  const alias = SECTION_ALIASES[trimmed];
  if (alias) return alias;
  if (needsSignIn(trimmed) && !signedIn) return "account";
  for (const section of DESKTOP_SETTINGS_SECTIONS) {
    if (section === trimmed) return section;
  }
  return "general";
}

/** Command palette entries (`open-settings-page`), one per available page. */
export function buildDesktopSettingsPaletteItems(signedIn: boolean): readonly PaletteItem[] {
  return DESKTOP_SETTINGS_SECTIONS.filter((section) => signedIn || !needsSignIn(section)).map(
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
