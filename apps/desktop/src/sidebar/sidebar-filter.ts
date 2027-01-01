import { foldTailLabel } from "@sigo/commands/agent-groups";
import type { SidebarSpacesSliceVm } from "sigo-native";

import { type DesktopMenuEntry, menuLabel } from "../ui/index.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import type { SidebarAgent } from "./sidebar-agents.ts";
import { computerIcon } from "./sidebar-row.ts";
import { computerName } from "./spaces-model.ts";

/** One computer needs no filter, and signed out there is only this one. */
export function canFilterComputers({ signedIn, computers }: SidebarSpacesSliceVm): boolean {
  return signedIn && computers.length > 1;
}

/** Whether the sidebar lists what is on a computer. What is on none belongs to the account. */
export function isListed(
  { shownEnvironmentId }: Pick<SidebarSpacesSliceVm, "shownEnvironmentId">,
  environmentId: string,
): boolean {
  return !shownEnvironmentId || environmentId === "" || environmentId === shownEnvironmentId;
}

/** The computer the sidebar lists, by name, or all of them. */
export function filterName({ shownEnvironmentId, computers }: SidebarSpacesSliceVm): string {
  const shown = computers.find(({ environmentId }) => environmentId === shownEnvironmentId);
  return shown ? computerName(shown) : "All computers";
}

/** `2 need you`, or empty when nobody does. */
export function needsLabel(count: number): string {
  return foldTailLabel(count, 0);
}

/** The agents that wait for an answer on the computers that are not listed. */
export function hiddenNeeds(
  spaces: Pick<SidebarSpacesSliceVm, "shownEnvironmentId">,
  agents: readonly SidebarAgent[],
): readonly SidebarAgent[] {
  return agents.filter(
    ({ state, target }) => state === "needs" && !isListed(spaces, target.target.environmentId),
  );
}

/** The menu of the filter: which computers to list, and who waits on those that are not. */
export function computerFilterMenu(
  spaces: SidebarSpacesSliceVm,
  agents: readonly SidebarAgent[],
  actions: Pick<SidebarActions, "showComputer" | "showAllComputers">,
): readonly DesktopMenuEntry[] {
  const waiting = hiddenNeeds(spaces, agents);
  return [
    {
      id: "filter-all",
      label: "All computers",
      icon: "layers",
      checked: !spaces.shownEnvironmentId,
      onSelect: actions.showAllComputers,
    },
    { type: "separator" },
    ...spaces.computers.map((computer) => {
      const { environmentId, online } = computer;
      const needs = needsLabel(
        waiting.filter(({ target }) => target.target.environmentId === environmentId).length,
      );
      return {
        id: `filter-${environmentId}`,
        label: menuLabel(computerName(computer), needs || (online ? null : "Offline")),
        icon: computerIcon(computer),
        checked: spaces.shownEnvironmentId === environmentId,
        onSelect: () => actions.showComputer(environmentId),
      };
    }),
  ];
}
