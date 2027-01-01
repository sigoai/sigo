import type {
  ComputerFoldVm,
  ComputerGroupSliceVm,
  MachineFoldVm,
  RemoteMachineGroupSliceVm,
  SidebarSpaceSliceVm,
  SidebarSpacesSliceVm,
} from "sigo-native";

import { spaceRefKey } from "../shell/space-ref.ts";
import { menuLabel } from "../ui/index.ts";
import type { SpaceIcon } from "../ui/index.ts";
import type { SidebarAgent } from "./sidebar-agents.ts";
import { isListed } from "./sidebar-filter.ts";
import { newSpaceUnavailableReason } from "./sidebar-menus.ts";
import {
  computerIcon,
  computerKey,
  machineKey,
  PLAIN_ROW,
  type SidebarRow,
  spaceKey,
  tailOf,
} from "./sidebar-row.ts";
import { spaceIconOf, type SpaceIcons } from "./space-icons.ts";
import {
  computerName,
  groupSpaces,
  resolveComputerStatusInfo,
  resolveComputerUpdate,
  resolveRemoteMachineNotice,
} from "./spaces-model.ts";

/** What the lists of the sidebar read of the Spaces: all but the Space in front. */
export type SidebarListing = Omit<SidebarSpacesSliceVm, "activeSpaceId">;

export interface SidebarPlacesInput {
  readonly spaces: SidebarListing;
  readonly agents: readonly SidebarAgent[];
  /** The computers that a person opened or folded. */
  readonly computerFolds: readonly ComputerFoldVm[];
  readonly machineFolds: readonly MachineFoldVm[];
  readonly icons: SpaceIcons;
  /** Remote machines that are being reached again, by row key. */
  readonly reconnecting: ReadonlySet<string>;
  readonly verificationCodes: ReadonlyMap<string, string>;
  readonly nowMs: number;
  /** It is known that there is no Space. While the app starts, they are only not there yet. */
  readonly noSpace: boolean;
}

/**
 * Every Space under its computer or its Remote machine, a worktree under its checkout
 * (`DeskShell.dc.html`, rule M3), on the computers that are listed. The computer and the machine
 * in use are open and the others wait folded. The only computer has no row until it has a Space or
 * something to say (decision 0186).
 */
export function buildPlaceRows(input: SidebarPlacesInput): readonly SidebarRow[] {
  const [only, ...others] = input.spaces.computers;
  if (
    input.noSpace &&
    only &&
    others.length === 0 &&
    only.spaces.length + only.remoteMachines.length === 0 &&
    resolveComputerStatusInfo(only).label === null
  ) {
    return [];
  }
  let spaceIndex = 0;
  return input.spaces.computers.flatMap((computer) => {
    const first = spaceIndex;
    const groups = groupSpaces(computer.spaces);
    // The icon of a Space comes from its place among all of them, folded ones too.
    spaceIndex += groups.length;
    if (!isListed(input.spaces, computer.environmentId)) return [];
    const head = computerRow(computer, input);
    if (head.expanded !== true) return [head];
    const listed = groups.map(({ space, members }, i) => ({
      machine: machineIn(computer.remoteMachines, space),
      members,
      rows: members.map((member) =>
        spaceRow(computer, member, member === space ? first + i : null, input),
      ),
    }));
    const on = (machine?: RemoteMachineGroupSliceVm) =>
      listed.filter((group) => group.machine === machine);
    const spacesOn = (machine?: RemoteMachineGroupSliceVm) =>
      on(machine).flatMap((group) => group.rows);
    const rows = [
      head,
      ...spacesOn(),
      ...computer.remoteMachines.flatMap((machine) => {
        const members = on(machine).flatMap((group) => group.members);
        const row = machineRow(machine, computer, members, input);
        return row.expanded === true ? [row, ...spacesOn(machine)] : [row];
      }),
    ];
    const end = rows.pop() ?? head;
    return [...rows, { ...end, last: true }];
  });
}

/** The mark each Space has in the sidebar, by `spaceRefKey`; null for a worktree, which has none. */
export function spaceMarks(
  { computers }: SidebarSpacesSliceVm,
  icons: SpaceIcons,
): ReadonlyMap<string, SpaceIcon | null> {
  const groups = computers.flatMap((computer) => groupSpaces(computer.spaces));
  return new Map(
    groups.flatMap(({ space, members }, index) =>
      members.map((member) => [
        spaceRefKey(member),
        member === space ? spaceIconOf(icons, spaceKey(space), index) : null,
      ]),
    ),
  );
}

/** The Remote machine that a Space, by row key, stands under. */
export function machineOf(
  { computers }: SidebarSpacesSliceVm,
  key: string,
): RemoteMachineGroupSliceVm | undefined {
  for (const { spaces, remoteMachines } of computers) {
    const space = spaces.find((one) => spaceKey(one) === key);
    if (space) return machineIn(remoteMachines, space);
  }
  return undefined;
}

function machineIn(
  machines: readonly RemoteMachineGroupSliceVm[],
  space: SidebarSpaceSliceVm,
): RemoteMachineGroupSliceVm | undefined {
  return space.isRemoteMachine
    ? machines.find(({ name }) => name === space.machineName)
    : undefined;
}

function computerRow(computer: ComputerGroupSliceVm, input: SidebarPlacesInput): SidebarRow {
  const { environmentId } = computer;
  const name = computerName(computer);
  const code = input.verificationCodes.get(environmentId);
  const status = resolveComputerStatusInfo(computer, {
    nowMs: input.nowMs,
    ...(code !== undefined && { verificationCode: code }),
  });
  const update = resolveComputerUpdate(computer);
  const off = status.offlineVisual;
  // Out of reach it still lists the places it had, so a person sees what is there.
  const holds = !off || computer.spaces.length + computer.remoteMachines.length > 0;
  const { activeEnvironmentId, shownEnvironmentId } = input.spaces;
  const inUse = environmentId === activeEnvironmentId;
  // The only one that is listed is what the person asked to see, also while it is away.
  const alone = environmentId === shownEnvironmentId;
  const chosen = input.computerFolds.find((fold) => fold.environmentId === environmentId);
  const open =
    holds && (chosen?.open ?? (alone || (inUse && (!off || computer.status === "offline"))));
  const addUnavailable = newSpaceUnavailableReason(computer);
  const here = input.agents.filter(
    ({ target: { target } }) =>
      target.kind === "terminal" && target.environmentId === environmentId,
  );
  return {
    ...PLAIN_ROW,
    key: computerKey(environmentId),
    target: { kind: "computer", computer },
    name,
    icon: computerIcon(computer),
    off,
    tail: open ? null : tailOf(here),
    extra: status.label?.startsWith("Offline") ? "Offline" : (status.label ?? ""),
    expanded: holds ? open : null,
    // A computer that cannot be reached says so in its row.
    addLabel: off ? "" : menuLabel(newSpaceOn(computer), addUnavailable),
    addOff: !off && addUnavailable !== null,
    retryLabel: update ? `Try ${name} again` : "",
    last: !open,
  };
}

/** `index` is `null` for a worktree, which has no dots of its own. */
function spaceRow(
  computer: ComputerGroupSliceVm,
  space: SidebarSpaceSliceVm,
  index: number | null,
  { agents, icons }: SidebarPlacesInput,
): SidebarRow {
  const { displayName: name } = space;
  const off = !space.online || resolveComputerStatusInfo(computer).offlineVisual;
  const ref = spaceRefKey(space);
  const hidden = tailOf(
    agents.filter(({ place }) => place.space !== null && spaceRefKey(place.space) === ref),
  );
  const working = hidden !== null && hidden.working > 0;
  const branch = space.branch?.trim() ?? "";
  const behind = space.behind ? `↓${space.behind}` : "";
  const key = spaceKey(space);
  return {
    ...PLAIN_ROW,
    key,
    target: { kind: "space", computer, space },
    level: index === null ? 2 : 1,
    name,
    icon: index === null ? "git-branch" : null,
    space: index === null ? null : { icon: spaceIconOf(icons, key, index), working },
    off,
    quiet: index === null,
    // A worktree has no dots that could move, so it shows the mark of an agent instead.
    state: hidden?.needs ? "needs" : working && index === null ? "working" : null,
    extra: [index === null || space.worktree.isDefaultBranch ? "" : branch, behind]
      .filter(Boolean)
      .join(" "),
    addLabel: off ? "" : `New in ${name}`,
  };
}

const newSpaceOn = (computer: ComputerGroupSliceVm) =>
  `New Space on ${computer.isSelf ? "this computer" : computer.name}`;

function machineRow(
  machine: RemoteMachineGroupSliceVm,
  computer: ComputerGroupSliceVm,
  members: readonly SidebarSpaceSliceVm[],
  { reconnecting, machineFolds, spaces, agents }: SidebarPlacesInput,
): SidebarRow {
  const notice = resolveRemoteMachineNotice(machine);
  const key = machineKey(machine);
  const online = machine.online && computer.online;
  const inUse = members.some(
    ({ environmentId, coreId }) =>
      environmentId === spaces.activeEnvironmentId && coreId === spaces.activeCoreId,
  );
  const chosen = machineFolds.find(
    ({ environmentId, machineId }) =>
      environmentId === machine.environmentId && machineId === machine.id,
  );
  const holds = members.length > 0;
  const open = holds && (chosen?.open ?? (inUse && online));
  const keys = new Set(members.map((space) => spaceRefKey(space)));
  const inside = agents.filter(
    ({ place }) => place.space !== null && keys.has(spaceRefKey(place.space)),
  );
  return {
    ...PLAIN_ROW,
    key,
    target: { kind: "machine", machine },
    level: 1,
    name: machine.name,
    icon: "server",
    off: !online,
    expanded: holds ? open : null,
    tail: open ? null : tailOf(inside),
    extra: reconnecting.has(key) ? "Connecting…" : (notice?.label ?? ""),
    addLabel: online ? `New Space on ${machine.name}` : "",
  };
}
