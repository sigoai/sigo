export { AccountDevicesSettingsPage, AccountSectionPlaceholder } from "./AccountSettingsPage.tsx";
export type {
  AccountDevicesSettingsPageProps,
  AccountSectionPlaceholderProps,
} from "./AccountSettingsPage.tsx";
export { AddPhoneContent, AddPhoneDialog } from "./AddPhoneDialog.tsx";
export type {
  AddPhoneContentProps,
  AddPhoneDialogProps,
  AddPhonePhase,
} from "./AddPhoneDialog.tsx";
export { DeskSettingsNav } from "./DeskSettingsNav.tsx";
export type { DeskSettingsNavProps, SettingsPlanTag } from "./DeskSettingsNav.tsx";
export {
  AppearanceSettingsPage,
  GeneralSettingsPage,
  ShortcutsSettingsPage,
  TerminalSettingsPage,
  ThisComputerSettingsPage,
  UpdatesSettingsPage,
} from "./LocalSettingsPages.tsx";
export type {
  AppearanceSettingsPageProps,
  DensityChoice,
  GeneralSettingsPageProps,
  ShortcutsSettingsPageProps,
  TerminalSettingsPageProps,
  ThemeChoice,
  ThisComputerSettingsPageProps,
  UpdatesSettingsPageProps,
} from "./LocalSettingsPages.tsx";
export { SettingsDialog } from "./SettingsDialog.tsx";
export type { DesktopSettingsPageSlots, SettingsDialogProps } from "./SettingsDialog.tsx";
export {
  buildDesktopSettingsPaletteItems,
  DESKTOP_SETTINGS_NAV_ITEMS,
  DESKTOP_SETTINGS_SECTION_TITLES,
  DESKTOP_SETTINGS_SECTIONS,
  normalizeDesktopSettingsSection,
  OPEN_SETTINGS_PAGE_COMMAND,
  visibleSettingsNavItems,
} from "./settings-sections.ts";
export type { DesktopSettingsSection, SettingsNavItemDescriptor } from "./settings-sections.ts";
