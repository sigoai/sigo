// The shared Spaces view (ADR-0033, decision 0069) opens over the workbench main area through the `spaces` search param,
// so the sidebar and the open computer stay mounted. `?spaces=open` shows the first Space; `?spaces=<id>` a given one.
// Kept apart from `space`, which still names the layout Project in workbench code.

/** `spaces` value that opens the view without naming a Space. */
export const SPACES_OPEN = "open";

/** Opens the Spaces view on the current page, optionally on one Space. */
export function spacesLink(spaceId: string = SPACES_OPEN) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({ ...previous, spaces: spaceId }),
  } as const;
}

/** Leaves the Spaces view and returns to the workbench underneath. */
export function closeSpacesLink() {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => {
      const { spaces: _spaces, ...rest } = previous;
      return rest;
    },
  } as const;
}

/** Space id the view should show: the requested one when listed, otherwise the first (oldest) Space. */
export function shownSpaceId(
  requested: string,
  spaces: readonly { readonly id: string }[],
): string | undefined {
  return spaces.find(({ id }) => id === requested)?.id ?? spaces[0]?.id;
}
