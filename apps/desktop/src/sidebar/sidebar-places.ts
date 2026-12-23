import type {
  ComputerGroupSliceVm,
  RemoteMachineGroupSliceVm,
  SidebarSpaceSliceVm,
  SidebarSpacesSliceVm,
} from "sigo-native";

import type { SidebarAgent } from "./sidebar-agents.ts";
import {
  BOT_CORE_PREFIX,
  computerIcon,
  computerKey,
  isOpen,
  PLAIN_ROW,
  type SidebarCurrent,
  type SidebarFolds,
  type SidebarRow,
  spaceKey,
  tailOf,
} from "./sidebar-row.ts";
import {
  groupSpaces,
  resolveComputerStatusInfo,
  resolveRemoteMachineNotice,
} from "./spaces-model.ts";

export interface SidebarPlacesInput {
  readonly spaces: SidebarSpacesSliceVm;
  readonly agents: readonly SidebarAgent[];
  readonly current: SidebarCurrent;
  readonly folds: SidebarFolds;
  readonly verificationCodes: ReadonlyMap<string, string>;
  readonly nowMs: number;
}

/**
 * Every Space under its computer, a worktree under its checkout (`DeskShell.dc.html`, rule M3).
 * The computer in use is open and the others wait folded.
 */
export function buildPlaceRows(input: SidebarPlacesInput): readonly SidebarRow[] {
  let spaceIndex = 0;
  return input.spaces.computers.flatMap((computer) => {
    const first = spaceIndex;
    const groups = groupSpaces(computer.spaces);
    // The color of a Space comes from its place among all of them, folded ones too.
    spaceIndex += groups.length;
    const head = computerRow(computer, input);
    if (head.expanded !== true) return [head];
    const rows = [
      head,
      ...groups.flatMap(({ members }, i) =>
        members.map((space) =>
          spaceRow(computer, space, space === members[0] ? first + i : null, input),
        ),
      ),
      ...(groups.length === 0 && computer.canCreate ? [newSpaceRow(computer)] : []),
      ...computer.remoteMachines.map(machineRow),
    ];
    const end = rows.pop() ?? head;
    return [...rows, { ...end, last: true }];
  });
}

function computerRow(computer: ComputerGroupSliceVm, input: SidebarPlacesInput): SidebarRow {
  const { environmentId, name } = computer;
  const code = input.verificationCodes.get(environmentId);
  const status = resolveComputerStatusInfo(computer, {
    nowMs: input.nowMs,
    ...(code !== undefined && { verificationCode: code }),
  });
  const off = status.offlineVisual;
  const key = computerKey(environmentId);
  const inUse = environmentId === input.spaces.activeEnvironmentId;
  const open = !off && isOpen(input.folds, key, inUse);
  const here = input.agents.filter(
    ({ target }) =>
      target.environmentId === environmentId && !target.coreId.startsWith(BOT_CORE_PREFIX),
  );
  return {
    ...PLAIN_ROW,
    key,
    target: { kind: "computer", computer },
    name,
    icon: computerIcon(computer),
    off,
    tail: open || off ? null : tailOf(here),
    extra: status.label?.startsWith("Offline") ? "Offline" : (status.label ?? ""),
    expanded: off ? null : open,
    addLabel: off || !computer.canCreate ? "" : `New Space on ${name}`,
    last: !open,
    tip: [name, status.label ?? ""].filter(Boolean).join(", "),
  };
}

/** `index` is `null` for a worktree, which has no dots of its own. */
function spaceRow(
  computer: ComputerGroupSliceVm,
  space: SidebarSpaceSliceVm,
  index: number | null,
  { spaces, agents, current }: SidebarPlacesInput,
): SidebarRow {
  const { environmentId, spaceId, displayName: name } = space;
  const selected =
    current.work &&
    environmentId === spaces.activeEnvironmentId &&
    spaceId === spaces.activeSpaceId;
  const inside = agents.filter(
    ({ target, place }) => target.environmentId === environmentId && place.spaceId === spaceId,
  );
  // The Space in front has its tabs above, which say it (rule M4).
  const hidden = selected ? null : tailOf(inside);
  const working = hidden !== null && hidden.working > 0;
  const branch = space.branch?.trim() ?? "";
  const behind = space.behind ? `↓${space.behind}` : "";
  return {
    ...PLAIN_ROW,
    key: spaceKey(environmentId, spaceId),
    target: { kind: "space", computer, space },
    level: index === null ? 2 : 1,
    name,
    icon: index === null ? "git-branch" : null,
    space: index === null ? null : { index, working },
    selected,
    quiet: index === null,
    // A worktree has no dots that could move, so it shows the mark of an agent instead.
    state: hidden?.needs ? "needs" : working && index === null ? "working" : null,
    extra: [index === null || space.isDefaultBranch ? "" : branch, behind]
      .filter(Boolean)
      .join(" "),
    addLabel: `New in ${name}`,
    tip: [name, branch === name ? "" : branch].filter(Boolean).join(", "),
  };
}

function newSpaceRow(computer: ComputerGroupSliceVm): SidebarRow {
  return {
    ...PLAIN_ROW,
    key: `new-space:${computer.environmentId}`,
    target: { kind: "newSpace", computer },
    level: 1,
    name: "New Space",
    icon: "plus",
    off: true,
    tip: `New Space on ${computer.name}`,
  };
}

function machineRow(machine: RemoteMachineGroupSliceVm): SidebarRow {
  const notice = resolveRemoteMachineNotice(machine);
  return {
    ...PLAIN_ROW,
    key: `machine:${machine.environmentId}:${machine.id}`,
    target: { kind: "machine", machine },
    level: 1,
    name: machine.name,
    icon: "server",
    off: !machine.online,
    extra: machine.online ? "" : "Offline",
    addLabel: notice.showNewSpace ? `New Space on ${machine.name}` : "",
    tip: [machine.name, notice.label].filter(Boolean).join(", "),
  };
}
