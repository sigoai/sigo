import type { ComputerGroupSliceVm, SidebarSpacesSliceVm, SidebarSpaceSliceVm } from "sigo-native";

/** Where the next agent runs: a Space and its computer. */
export interface Place {
  readonly computer: ComputerGroupSliceVm;
  readonly space: SidebarSpaceSliceVm;
}

/** The Space the person picked, else the one in front, else the first that can be reached. */
export function resolvePlace(
  spaces: SidebarSpacesSliceVm | undefined,
  pickedSpaceId: string,
): Place | null {
  const reachable = (spaces?.computers ?? [])
    .filter((computer) => computer.online)
    .flatMap((computer) => computer.spaces.map((space) => ({ computer, space })));
  const find = (id: string | undefined) => reachable.find(({ space }) => space.spaceId === id);
  return find(pickedSpaceId) ?? find(spaces?.activeSpaceId) ?? reachable[0] ?? null;
}
