import type { LayoutShellSnapshot, SidebarSpacesSliceVm } from "sigo-native";

/** A Space and the core that has it. Two cores can use the same Space id. */
export interface SpaceRef {
  readonly environmentId: string;
  readonly coreId: string;
  readonly spaceId: string;
}

export function spaceRefKey({ environmentId, coreId, spaceId }: SpaceRef): string {
  return `${environmentId}:${coreId}:${spaceId}`;
}

/** The key of the Space in front, or null while the Spaces are not known. */
export function spaceKeyInFront(spaces: SidebarSpacesSliceVm | undefined): string | null {
  if (!spaces) return null;
  const { activeEnvironmentId: environmentId, activeCoreId: coreId } = spaces;
  return spaceRefKey({ environmentId, coreId, spaceId: spaces.activeSpaceId });
}

/** `target` and `spaceId` of a layout intent. */
export function spaceIntent({ environmentId, coreId, spaceId }: SpaceRef) {
  return { target: { environmentId, coreId }, spaceId };
}

/** The layout answered a `selectSpace` by showing this Space. */
export function isInFront(layout: LayoutShellSnapshot, space: SpaceRef): boolean {
  const { connected, environmentId, coreId, activeSpaceId } = layout;
  return (
    connected &&
    spaceRefKey({ environmentId, coreId, spaceId: activeSpaceId }) === spaceRefKey(space)
  );
}
