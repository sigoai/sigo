import { type Accessor, untracked } from "nsh";
import type { ComputerGroupSliceVm, SidebarSpacesSliceVm } from "sigo-native";

import { handleTargetedCommand } from "../shortcuts/index.ts";
import type { SidebarActions } from "./sidebar-actions.ts";
import { groupRows, type SidebarAgentGroup } from "./sidebar-agent-groups.ts";
import type { SidebarAgent } from "./sidebar-agents.ts";
import { isListed } from "./sidebar-filter.ts";
import { machineOf } from "./sidebar-places.ts";
import { agentIdentity, agentKey, computerKey, type SidebarRow, spaceKey } from "./sidebar-row.ts";
import type { RevealedRow } from "./SidebarTreeRow.tsx";

export interface SidebarCommandOptions {
  readonly actions: SidebarActions;
  readonly spaces: Accessor<SidebarSpacesSliceVm>;
  readonly placeRows: Accessor<readonly SidebarRow[]>;
  readonly agents: Accessor<readonly SidebarAgent[]>;
  readonly groups: Accessor<readonly SidebarAgentGroup[]>;
  /** Row key of the agent in front, or empty. */
  readonly frontAgent: Accessor<string>;
  /** Brings the sidebar into view. */
  readonly onReveal: () => void;
  readonly onRevealed: (row: RevealedRow) => void;
  readonly onRetry: (computer: ComputerGroupSliceVm) => void;
  readonly onRename: (key: string) => void;
  readonly onUnfold: (group: SidebarAgentGroup) => void;
  readonly onMenu: (row: SidebarRow) => void;
}

/** Commands from elsewhere that are about one row of the sidebar. */
export function handleSidebarCommands(options: SidebarCommandOptions): void {
  const { actions } = options;

  const revealRow = (row: RevealedRow, environmentId: string) => {
    if (!isListed(options.spaces(), environmentId)) actions.showComputer(environmentId);
    actions.setComputerOpen(environmentId, true);
    options.onReveal();
    options.onRevealed(row);
  };
  handleTargetedCommand("show-computer", (environmentId) => {
    const { computers } = untracked(options.spaces);
    const computer = computers.find((group) => group.environmentId === environmentId);
    if (computer) {
      untracked(() => {
        options.onRetry(computer);
        const key = computerKey(environmentId);
        // Without a row it would take the keyboard later, when its first Space is made.
        const comes = !isListed(options.spaces(), environmentId);
        if (comes || options.placeRows().some((row) => row.key === key)) {
          revealRow({ key, focus: true }, environmentId);
        } else options.onReveal();
      });
    }
    return true;
  });
  handleTargetedCommand("rename-space", (targetKey) => {
    const { activeEnvironmentId, activeCoreId, activeSpaceId } = options.spaces();
    const key = spaceKey({
      environmentId: activeEnvironmentId,
      coreId: activeCoreId,
      spaceId: activeSpaceId,
    });
    if (key !== targetKey) return false;
    untracked(() => {
      const machine = machineOf(options.spaces(), key);
      if (machine) actions.setMachineOpen(machine.environmentId, machine.id, true);
      revealRow({ key, focus: false }, activeEnvironmentId);
      options.onRename(key);
    });
    return true;
  });

  handleTargetedCommand("show-request", (request) => {
    const asking = options.agents().find(({ target }) => agentIdentity(target) === request);
    // Its row can come a moment after the request.
    if (!asking) return false;
    const { environmentId } = asking.target.target;
    if (!isListed(options.spaces(), environmentId)) {
      untracked(() => actions.showComputer(environmentId));
      return false;
    }
    const key = agentKey(asking.target);
    const group = options
      .groups()
      .find((one) => one.members.some((each) => agentKey(each) === key));
    const row = group && groupRows(group, options.frontAgent()).find((one) => one.key === key);
    if (!row) return false;
    untracked(() => {
      options.onUnfold(group);
      options.onReveal();
      options.onRevealed({ key, focus: true });
      options.onMenu(row);
    });
    return true;
  });
}
