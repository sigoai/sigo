import type {
  ComputerGroupSliceVm,
  InboxEntrySliceVm,
  SidebarInboxSliceVm,
  SidebarSpacesSliceVm,
  SidebarSpaceSliceVm,
} from "sigo-native";

/** Where the next agent runs: a Space and its computer. */
export interface HomeTarget {
  readonly computer: ComputerGroupSliceVm;
  readonly space: SidebarSpaceSliceVm;
}

/** The Space the person picked, else the one in front, else the first that can be reached. */
export function resolveHomeTarget(
  spaces: SidebarSpacesSliceVm | undefined,
  pickedSpaceId: string,
): HomeTarget | null {
  const reachable = (spaces?.computers ?? [])
    .filter((computer) => computer.online)
    .flatMap((computer) => computer.spaces.map((space) => ({ computer, space })));
  const find = (id: string | undefined) => reachable.find(({ space }) => space.spaceId === id);
  return find(pickedSpaceId) ?? find(spaces?.activeSpaceId) ?? reachable[0] ?? null;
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
