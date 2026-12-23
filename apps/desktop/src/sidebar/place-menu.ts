import type { SidebarSpacesSliceVm } from "sigo-native";

import type { DesktopMenuEntry } from "../ui/index.ts";
import { computerIcon } from "./sidebar-row.ts";
import { computerName } from "./spaces-model.ts";

/** Every Space under its computer, to choose where work runs (`DeskNewTerminal`). */
export function placeMenu(
  spaces: SidebarSpacesSliceVm | undefined,
  currentSpaceId: string | undefined,
  onPick: (spaceId: string) => void,
): readonly DesktopMenuEntry[] {
  const items: DesktopMenuEntry[] = [];
  for (const computer of spaces?.computers ?? []) {
    const hint = computer.online ? "" : "Offline";
    if (items.length > 0) items.push({ type: "separator" });
    items.push({
      id: `computer:${computer.environmentId}`,
      label: computerName(computer),
      icon: computerIcon(computer),
      disabled: true,
      hint,
    });
    for (const space of computer.spaces) {
      items.push({
        id: `space:${space.spaceId}`,
        label: space.displayName,
        checked: space.spaceId === currentSpaceId,
        disabled: !computer.online,
        hint,
        onSelect: () => onPick(space.spaceId),
      });
    }
  }
  return items;
}
