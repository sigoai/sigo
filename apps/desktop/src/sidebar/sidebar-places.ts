import type {
  ComputerFoldVm,
  ComputerGroupSliceVm,
  RemoteMachineGroupSliceVm,
  SidebarSpaceSliceVm,
  SidebarSpacesSliceVm,
} from "sigo-native";

import { type SpaceRef, spaceRefKey } from "../shell/space-ref.ts";
import { menuLabel } from "../ui/index.ts";
import type { SidebarAgent } from "./sidebar-agents.ts";
import { newSpaceUnavailableReason } from "./sidebar-menus.ts";
import {
  computerIcon,
  computerKey,
  PLAIN_ROW,
  type SidebarCurrent,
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

export interface SidebarPlacesInput {
  readonly spaces: SidebarSpacesSliceVm;
  readonly agents: readonly SidebarAgent[];
  readonly current: SidebarCurrent;
  /** The computers that a person opened or folded. */
  readonly computerFolds: readonly ComputerFoldVm[];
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
 * (`DeskShell.dc.html`, rule M3). The computer in use is open and the others wait folded. The only
 * computer has no row until it has a Space or something to say (decision 0186).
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
    const head = computerRow(computer, input);
    if (head.expanded !== true) return [head];
    const listed = groups.map(({ space, members }, i) => ({
      machine: computer.remoteMachines.find(
        ({ name }) => space.isRemoteMachine && name === space.machineName,
      ),
      rows: members.map((member) =>
        spaceRow(computer, member, member === space ? first + i : null, input),
      ),
    }));
    const spacesOn = (machine?: RemoteMachineGroupSliceVm) =>
      listed.filter((group) => group.machine === machine).flatMap((group) => group.rows);
    const rows = [
      head,
      ...spacesOn(),
      ...computer.remoteMachines.flatMap((machine) => [
        machineRow(machine, computer, input),
        ...spacesOn(machine),
      ]),
    ];
    const end = rows.pop() ?? head;
    return [...rows, { ...end, last: true }];
  });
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
  const inUse = environmentId === input.spaces.activeEnvironmentId;
  const chosen = input.computerFolds.find((fold) => fold.environmentId === environmentId);
  const open = holds && (chosen?.open ?? (inUse && !off));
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
    tip: [[name, status.label].filter(Boolean).join(", "), update?.detail]
      .filter(Boolean)
      .join("\n"),
  };
}

/** `index` is `null` for a worktree, which has no dots of its own. */
function spaceRow(
  computer: ComputerGroupSliceVm,
  space: SidebarSpaceSliceVm,
  index: number | null,
  { spaces, agents, current, icons }: SidebarPlacesInput,
): SidebarRow {
  const { displayName: name } = space;
  const off = !space.online || resolveComputerStatusInfo(computer).offlineVisual;
  const isThis = (other: SpaceRef) => spaceRefKey(other) === spaceRefKey(space);
  const selected =
    current.work &&
    isThis({
      environmentId: spaces.activeEnvironmentId,
      coreId: spaces.activeCoreId,
      spaceId: spaces.activeSpaceId,
    });
  const inside = agents.filter(({ place }) => place.space !== null && isThis(place.space));
  // The Space in front has its tabs above, which say it (rule M4).
  const hidden = selected ? null : tailOf(inside);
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
    selected,
    off,
    quiet: index === null,
    // A worktree has no dots that could move, so it shows the mark of an agent instead.
    state: hidden?.needs ? "needs" : working && index === null ? "working" : null,
    extra: [index === null || space.isDefaultBranch ? "" : branch, behind]
      .filter(Boolean)
      .join(" "),
    addLabel: off ? "" : `New in ${name}`,
    tip: [
      space.machineName ? `${name} on ${space.machineName}` : name,
      branch === name ? "" : branch,
      off ? "Offline" : "",
    ]
      .filter(Boolean)
      .join(", "),
  };
}

const newSpaceOn = (computer: ComputerGroupSliceVm) =>
  `New Space on ${computer.isSelf ? "this computer" : computer.name}`;

function machineRow(
  machine: RemoteMachineGroupSliceVm,
  computer: ComputerGroupSliceVm,
  { reconnecting }: SidebarPlacesInput,
): SidebarRow {
  const notice = resolveRemoteMachineNotice(machine);
  const key = `machine:${machine.environmentId}:${machine.id}`;
  const online = machine.online && computer.online;
  return {
    ...PLAIN_ROW,
    key,
    target: { kind: "machine", machine },
    level: 1,
    name: machine.name,
    icon: "server",
    off: !online,
    extra: reconnecting.has(key) ? "Connecting…" : (notice?.label ?? ""),
    addLabel: online ? `New Space on ${machine.name}` : "",
    tip: [machine.name, notice?.detail].filter(Boolean).join(", "),
  };
}
