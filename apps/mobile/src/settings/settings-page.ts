// The pages of Settings and how they lie inside each other (board IOSSettings, decision 0236).

export type SettingsPage =
  | "open"
  | "account"
  | "methods"
  | "plan"
  | "plans"
  | "device"
  | "notifications"
  | "appearance"
  | "keyboard"
  | "models";

/** The pages after Account, on the first page and in the list of the window, in the order and words of Desktop. */
export const LISTED_PAGES = ["notifications", "appearance", "keyboard", "models"] as const;

export const PAGE_TITLE: Readonly<Record<SettingsPage, string>> = {
  open: "Settings",
  account: "Account",
  methods: "Sign-in methods",
  plan: "Plan",
  plans: "Plans",
  device: "Confirm sign-in",
  notifications: "Notifications",
  appearance: "Appearance",
  keyboard: "Keyboard",
  models: "Models",
};

/** The page that Back leads to; none on the first page. The window has no first page, so there the plan is in Account. */
export function parentPage(page: SettingsPage, window = false): SettingsPage | undefined {
  if (page === "open") return undefined;
  if (page === "device" || page === "methods" || (window && page === "plan")) return "account";
  return page === "plans" ? "plan" : "open";
}

/** From the first page to this one. */
export function pagePath(page: SettingsPage, window = false): readonly SettingsPage[] {
  const parent = parentPage(page, window);
  return parent === undefined ? [page] : [...pagePath(parent, window), page];
}

/** Pages that bring their own scroll view, because something stays at their foot. */
export function scrollsItself(page: SettingsPage): boolean {
  return page === "plans" || page === "device";
}
