import type { SidebarActions } from "../sidebar/sidebar-actions.ts";
import type { DesktopMenuEntry } from "../ui/index.ts";

/** The menu at the foot of the navigation (`DeskSidebarMenus.dc.html`): whose it is, then Settings. */
export function accountMenu(
  name: string,
  actions: Pick<SidebarActions, "openSettings" | "signOut">,
  onSettings: () => void,
): readonly DesktopMenuEntry[] {
  return [
    { id: "account-name", label: name, disabled: true },
    {
      id: "account-settings",
      label: "Settings",
      icon: "settings",
      shortcut: "mod+,",
      onSelect: onSettings,
    },
    {
      id: "account-add-phone",
      label: "Add phone…",
      icon: "smartphone",
      onSelect: () => actions.openSettings("add-phone"),
    },
    { type: "separator" },
    { id: "account-sign-out", label: "Sign out", icon: "log-out", onSelect: actions.signOut },
  ];
}
