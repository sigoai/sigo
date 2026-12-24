import type { SidebarSpacesSliceVm } from "sigo-native";

import { type SpaceRef, spaceRefKey } from "../shell/space-ref.ts";
import { type DesktopMenuEntry, menuLabel } from "../ui/index.ts";
import { computerIcon } from "./sidebar-row.ts";
import { computerName } from "./spaces-model.ts";

/** Every Space under its computer, to choose where work runs (`DeskNewTerminal`). */
export function placeMenu(
  spaces: SidebarSpacesSliceVm | undefined,
  current: SpaceRef | undefined,
  onPick: (space: SpaceRef) => void,
): readonly DesktopMenuEntry[] {
  const items: DesktopMenuEntry[] = [];
  for (const computer of spaces?.computers ?? []) {
    if (items.length > 0) items.push({ type: "separator" });
    items.push({
      id: `computer:${computer.environmentId}`,
      label: menuLabel(computerName(computer), computer.online ? null : "Offline"),
      icon: computerIcon(computer),
      disabled: true,
    });
    for (const space of computer.spaces) {
      const online = computer.online && space.online;
      const { displayName, machineName } = space;
      items.push({
        id: `space:${spaceRefKey(space)}`,
        label: menuLabel(
          machineName ? `${displayName} on ${machineName}` : displayName,
          // Its computer says it already when all of it is away.
          computer.online && !online ? "Offline" : null,
        ),
        checked: current !== undefined && spaceRefKey(current) === spaceRefKey(space),
        disabled: !online,
        onSelect: () => onPick(space),
      });
    }
  }
  return items;
}
