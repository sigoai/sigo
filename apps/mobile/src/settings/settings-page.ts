// The pages of Settings and how they lie inside each other (board IOSSettings, decision 0236).

export type SettingsPage =
  | "open"
  | "account"
  | "plan"
  | "plans"
  | "device"
  | "notifications"
  | "appearance"
  | "keyboard"
  | "models";

/** The four pages of the first page and of the window's list, in the order and words of Desktop. */
export const LISTED_PAGES = ["notifications", "appearance", "keyboard", "models"] as const;
export type ListedPage = (typeof LISTED_PAGES)[number];

export const PAGE_TITLE: Readonly<Record<SettingsPage, string>> = {
  open: "Settings",
  account: "Account",
  plan: "Plan",
  plans: "Plans",
  device: "Confirm sign-in",
  notifications: "Notifications",
  appearance: "Appearance",
  keyboard: "Keyboard",
  models: "Models",
};

/** The page that Back leads to; none on the first page. */
export function parentPage(page: SettingsPage): SettingsPage | undefined {
  if (page === "open") return undefined;
  if (page === "plan" || page === "device") return "account";
  return page === "plans" ? "plan" : "open";
}

/** From the first page to this one. */
export function pagePath(page: SettingsPage): readonly SettingsPage[] {
  const parent = parentPage(page);
  return parent === undefined ? [page] : [...pagePath(parent), page];
}

/** Pages that bring their own scroll view, because something stays at their foot. */
export function scrollsItself(page: SettingsPage): boolean {
  return page === "plans" || page === "device";
}
