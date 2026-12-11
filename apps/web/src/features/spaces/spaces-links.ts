// The shared Spaces view (ADR-0033, decision 0069) opens over the workbench main area through the `spaces` search param,
// so the sidebar and the open computer stay mounted. `?spaces=open` shows the first Space; `?spaces=<id>` a given one.
// Kept apart from `space`, which still names the layout Project in workbench code. `spaceSettings` opens the Space
// settings dialog (decision 0074) for the shown Space on its General or Members page.

/** `spaces` value that opens the view without naming a Space. */
export const WORKSPACES_OPEN = "open";

/** Space settings pages that can be opened; Statuses and Labels arrive with later tickets. */
export const WORKSPACE_SETTINGS_PAGES = ["general", "members"] as const;
export type WorkspaceSettingsPage = (typeof WORKSPACE_SETTINGS_PAGES)[number];

function withoutWorkspaceSettings(previous: Record<string, unknown>): Record<string, unknown> {
  const {
    spaceSettings: _spaceSettings,
    task: _task,
    page: _page,
    design: _design,
    ...rest
  } = previous;
  return rest;
}

/** Opens the Spaces view on the current page, optionally on one Space; switching Spaces closes Space settings. */
export function workspacesLink(workspaceId: string = WORKSPACES_OPEN) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...withoutWorkspaceSettings(previous),
      spaces: workspaceId,
    }),
  } as const;
}

/** Opens Space settings on `page` for the Space the view shows. */
export function workspaceSettingsLink(page: WorkspaceSettingsPage = "general") {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({ ...previous, spaceSettings: page }),
  } as const;
}

/** Closes Space settings and stays on the Spaces view. */
export function closeWorkspaceSettingsLink() {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => withoutWorkspaceSettings(previous),
  } as const;
}

/** Leaves the Spaces view and returns to the workbench underneath. */
export function closeWorkspacesLink() {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => {
      const { spaces: _spaces, ...rest } = withoutWorkspaceSettings(previous);
      return rest;
    },
  } as const;
}

/** Space id the view should show: the requested one when listed, otherwise the first (oldest) Space for `open`. */
export function shownWorkspaceId(
  requested: string,
  workspaces: readonly { readonly id: string }[],
): string | undefined {
  const matched = workspaces.find(({ id }) => id === requested)?.id;
  if (matched) return matched;
  return requested === WORKSPACES_OPEN ? workspaces[0]?.id : undefined;
}
