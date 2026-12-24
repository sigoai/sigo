import type { LayoutShellSnapshot } from "sigo-native";

/** A Space and the core that has it. Two cores can use the same Space id. */
export interface SpaceRef {
  readonly environmentId: string;
  readonly coreId: string;
  readonly spaceId: string;
}

export function spaceRefKey({ environmentId, coreId, spaceId }: SpaceRef): string {
  return `${environmentId}:${coreId}:${spaceId}`;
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
