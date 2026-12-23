import type {
  ComputerGroupSliceVm,
  InboxEntrySliceVm,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  SidebarSpaceSliceVm,
} from "sigo-native";

import { spaceRefKey } from "../shell/space-ref.ts";

/** Where the next agent runs: a Space and its computer. */
export interface HomeTarget {
  readonly computer: ComputerGroupSliceVm;
  readonly space: SidebarSpaceSliceVm;
}

/** The Space the person picked (`spaceRefKey`), else the one in front, else the first that can be reached. */
export function resolveHomeTarget(
  spaces: SidebarSpacesSliceVm | undefined,
  pickedKey: string,
): HomeTarget | null {
  const reachable = (spaces?.computers ?? [])
    .filter((computer) => computer.online)
    .flatMap((computer) =>
      computer.spaces.filter((space) => space.online).map((space) => ({ computer, space })),
    );
  return (
    reachable.find(({ space }) => spaceRefKey(space) === pickedKey) ??
    reachable.find(({ space }) => isActiveSpace(spaces, space)) ??
    reachable[0] ??
    null
  );
}

/** The Space is the one in front. */
export function isActiveSpace(
  spaces: SidebarSpacesSliceVm | undefined,
  { environmentId, coreId, spaceId }: SidebarSpaceSliceVm,
): boolean {
  return (
    environmentId === spaces?.activeEnvironmentId &&
    coreId === spaces.activeCoreId &&
    spaceId === spaces.activeSpaceId
  );
}

/** Agents and Bots at work on a computer, for its tray. */
export function runningOn(
  inbox: SidebarInboxSliceVm | undefined,
  environmentId: string,
): readonly InboxEntrySliceVm[] {
  return (inbox?.entries ?? []).filter(
    (entry) =>
      entry.target.environmentId === environmentId &&
      entry.state === "In progress" &&
      entry.depth === 0 &&
      !entry.snoozed &&
      !entry.computerOffline,
  );
}
