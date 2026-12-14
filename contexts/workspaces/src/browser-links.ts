export interface WorkspaceBrowserResource {
  readonly kind: "task" | "document" | "project" | "design";
  readonly id: string;
}

export function workspaceBrowserSearch(
  workspaceId: string,
  resource?: WorkspaceBrowserResource,
): Record<string, string> {
  return { workspaces: workspaceId, ...(resource && { [resource.kind]: resource.id }) };
}
