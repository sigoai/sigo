type BareCore = { coreId: string };

// Target core for creating a new Space (SIGO-195 review A2): sidebar group header `+`, Cmd+K, and worktree entry share the same rule.
// Check the focused terminal's core in the main area first, then the selected Space in the sidebar, and finally fall back to this Computer's first core.
// This ensures clicking the group header from a Machine target terminal page does not fall back to the local core or home directory cwd.

export interface SpaceTargetFocus {
  environmentId: string;
  coreId: string;
}

/** Focused terminal and selected Space only apply if they belong to this Computer; otherwise use the first core. */
export function resolveSpaceCore({
  cores,
  focusedCoreId,
  selectedCoreId,
}: {
  cores: readonly BareCore[];
  focusedCoreId?: string | undefined;
  selectedCoreId?: string | undefined;
}): string | undefined {
  const ids = new Set(cores.map(({ coreId }) => coreId));
  if (focusedCoreId && ids.has(focusedCoreId)) return focusedCoreId;
  if (selectedCoreId && ids.has(selectedCoreId)) return selectedCoreId;
  return cores[0]?.coreId;
}

/** Both focus and selection carry an Environment; ignore when switched to another Computer. */
export function spaceTargetCore({
  directory,
  focus,
  selected,
}: {
  directory: { environmentId: string; cores: readonly BareCore[] } | undefined;
  focus?: SpaceTargetFocus | undefined;
  selected?: SpaceTargetFocus | undefined;
}): string | undefined {
  if (!directory) return undefined;
  return resolveSpaceCore({
    cores: directory.cores,
    focusedCoreId: focus?.environmentId === directory.environmentId ? focus.coreId : undefined,
    selectedCoreId:
      selected?.environmentId === directory.environmentId ? selected.coreId : undefined,
  });
}
