import type { PaletteItem } from "@sigo/commands";
import { z } from "zod";

// Settings is a modal overlay on the current page driven by `settings=<section>` in the root route's search params:
// opening, switching sections, and closing only update this param while preserving the path and other search params
// (`service`, Space, terminal). Refreshing, copying the URL, and Back/Forward restore the same section, and closing returns to the previous page.

/**
 * Settings section: `general` appears only with a local environment connection (desktop, local browser); `tokens`
 * (Personal access tokens, decision 0100) only while signed in to an account; all other sections are universal.
 */
export const settingsSectionSchema = z.enum([
  "general",
  "appearance",
  "keyboard",
  "account",
  "methods",
  "plan",
  "models",
  "connectors",
  "tokens",
]);
export type SettingsSection = z.infer<typeof settingsSectionSchema>;

/** Section names shown in the Settings dialog navigation and in the Command palette. */
export const SETTINGS_SECTION_LABELS: Readonly<Record<SettingsSection, string>> = {
  general: "General",
  appearance: "Appearance",
  keyboard: "Shortcuts",
  account: "Account and devices",
  methods: "Sign-in methods",
  plan: "Plan and usage",
  models: "Models",
  connectors: "Connectors",
  tokens: "Personal access tokens",
};

/** Read after Settings entries whose dot points at This computer. */
export const COMPUTER_NOTICE = "this computer needs attention";

/** Primary Command of a settings page Palette item: open Settings on that section. */
export const OPEN_SETTINGS_PAGE_COMMAND = "open-settings-page";

/**
 * Settings page Palette items (ADR-0065, SIGO-739): one per section this shell shows, so the palette never offers a
 * page the dialog would replace with its default. The word `Settings` matches every page.
 */
export function settingsPaletteItems(sections: readonly SettingsSection[]): PaletteItem[] {
  return sections.map((section) => ({
    ref: { kind: "settings-page", pageId: section },
    title: SETTINGS_SECTION_LABELS[section],
    searchTerms: ["Settings"],
    primaryCommand: OPEN_SETTINGS_PAGE_COMMAND,
    enterable: false,
  }));
}

/** Root route `settings` search param: invalid sections are dropped so the dialog stays closed. */
export const settingsParamSchema = settingsSectionSchema.optional().catch(undefined);

/**
 * Shell capabilities: whether a native shell (Host, desktop) or local environment connection (desktop, local browser)
 * is present, and whether the signed-in session can manage Personal access tokens.
 */
export interface ShellTraits {
  readonly host: boolean;
  readonly local: boolean;
  readonly tokens: boolean;
}

/** Sections visible to a shell, in navigation order; `tokens` is listed only while the session can manage tokens. */
export function settingsSections({
  local,
  tokens,
}: Pick<ShellTraits, "local" | "tokens">): readonly SettingsSection[] {
  const sections: SettingsSection[] = local
    ? ["general", "appearance", "keyboard", "account", "plan", "models", "connectors"]
    : ["appearance", "keyboard", "account", "plan", "models", "connectors"];
  return tokens ? [...sections, "tokens"] : sections;
}

/** Default section when opening Settings: "general" on desktop, "appearance" in browsers (including local browser). */
export function defaultSection(shell: ShellTraits): SettingsSection {
  return shell.host ? "general" : "appearance";
}

/** Falls back to the default section if the requested section does not belong to this shell. */
export function resolveSection(requested: SettingsSection, shell: ShellTraits): SettingsSection {
  if (requested === "methods") return requested;
  return settingsSections(shell).includes(requested) ? requested : defaultSection(shell);
}

/**
 * Opens (or switches to) a settings section on the current page. Use `replace` when switching sections inside the
 * dialog so Back closes the dialog instead of stepping through sections.
 */
export function settingsLink(section: SettingsSection, replace = false) {
  return {
    to: ".",
    state: true,
    search: (previous: Record<string, unknown>) => ({ ...previous, settings: section }),
    ...(replace && { replace: true }),
  } as const;
}

/** Closes the settings dialog by removing `settings` while staying on the current page. */
export function closeSettingsLink() {
  return {
    to: ".",
    state: true,
    search: ({
      settings: _closed,
      methodResult: _result,
      methodProvider: _provider,
      ...rest
    }: Record<string, unknown>) => rest,
  } as const;
}
