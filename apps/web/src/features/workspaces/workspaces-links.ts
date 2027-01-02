import { buildPageAddress, type Page } from "@sigo/commands";
import { documentLinkReference } from "@sigo/documents/contract";
import { projectLinkReference, type WorkspaceBrowserResource } from "@sigo/workspaces/contract";
import { z } from "zod";

/** Workspace settings pages that can be opened, including Statuses. */
export const WORKSPACE_SETTINGS_PAGES = [
  "general",
  "members",
  "statuses",
  "labels",
  "lark",
] as const;
export type WorkspaceSettingsPage = (typeof WORKSPACE_SETTINGS_PAGES)[number];

const workspaceSearchId = z
  .preprocess(
    (value) => (typeof value === "number" || typeof value === "boolean" ? String(value) : value),
    z.string().min(1).max(256),
  )
  .optional()
  .catch(undefined);

export const workspaceSettingsSchema = z.enum(WORKSPACE_SETTINGS_PAGES).optional().catch(undefined);

export const workspaceBrowserSearchSchema = z.object({
  workspaces: workspaceSearchId,
  workspaceSettings: workspaceSettingsSchema,
  task: workspaceSearchId,
  /** The comment of the open Task to go to. */
  taskComment: workspaceSearchId,
  taskLabel: z.string().min(1).max(64).optional().catch(undefined),
  taskStatus: z.string().min(1).max(64).optional().catch(undefined),
  taskView: z.string().min(1).max(64).optional().catch(undefined),
  document: workspaceSearchId,
  documentComment: workspaceSearchId,
  project: workspaceSearchId,
  sharedExplainer: z.uuid().optional().catch(undefined),
  tab: z.enum(["projects", "documents", "explainers"]).optional().catch(undefined),
  design: workspaceSearchId,
});

/** What an address shows of a Workspace. */
export type LinkedWorkspaceResource = WorkspaceBrowserResource & {
  /** The comment to go to on a Task or Document. */
  readonly commentId?: string | undefined;
};

export function linkedWorkspaceResource(
  search: z.infer<typeof workspaceBrowserSearchSchema>,
): LinkedWorkspaceResource | undefined {
  const entry = (["task", "document", "project", "design"] as const).find((kind) => search[kind]);
  const id = entry && search[entry];
  if (!entry || !id) return undefined;
  const commentId =
    entry === "task"
      ? search.taskComment
      : entry === "document"
        ? search.documentComment
        : undefined;
  return { kind: entry, id, ...(commentId && { commentId }) };
}

export function pageLink(page: Page) {
  return { to: ".", href: buildPageAddress(page) } as const;
}

export function workspacesLink(address?: string) {
  return pageLink(address ? { kind: "tasks", address } : { kind: "workspaces" });
}

export function workspaceLabelTasksLink(address: string, label: string) {
  return pageLink({ kind: "tasks", address, label });
}

export function taskViewLink(address: string, view: string | undefined) {
  return pageLink({ kind: "tasks", address, view });
}

export function workspaceStatusTasksLink(address: string, status: string) {
  return pageLink({ kind: "tasks", address, status });
}

export function workspaceSettingsLink(page: WorkspaceSettingsPage = "general") {
  return {
    to: ".",
    state: true,
    search: (previous: Record<string, unknown>) => ({ ...previous, workspaceSettings: page }),
  } as const;
}

export function workspaceMembersLink(address: string) {
  return pageLink({ kind: "tasks", address, workspaceSettings: "members" });
}

export function closeWorkspaceSettingsLink() {
  return {
    to: ".",
    state: true,
    search: (previous: Record<string, unknown>) => {
      const { workspaceSettings: _workspaceSettings, ...rest } = previous;
      return rest;
    },
  } as const;
}

export function taskLink(address: string, taskId: string, comment?: string) {
  return pageLink({ kind: "task", address, taskId, comment });
}

export function projectsLink(address: string) {
  return pageLink({ kind: "projects", address });
}

export function documentsLink(address: string) {
  return pageLink({ kind: "documents", address });
}

export function workspaceExplainersLink(address: string, explainerId?: string) {
  return pageLink(
    explainerId
      ? { kind: "sharedExplainer", address, explainerId }
      : { kind: "sharedExplainers", address },
  );
}

export function workspaceTabLink(
  address: string,
  tab: "Tasks" | "Projects" | "Documents" | "Explainers",
) {
  if (tab === "Explainers") return workspaceExplainersLink(address);
  if (tab === "Projects") return projectsLink(address);
  if (tab === "Documents") return documentsLink(address);
  return workspacesLink(address);
}

export function documentLink(
  address: string,
  document: string | Parameters<typeof documentLinkReference>[0],
  comment?: string,
) {
  const id = typeof document === "string" ? document : documentLinkReference(document);
  return pageLink({ kind: "document", address, document: id, comment });
}

export function projectLink(
  address: string,
  project: string | Parameters<typeof projectLinkReference>[0],
) {
  const id = typeof project === "string" ? project : projectLinkReference(project);
  return pageLink({ kind: "project", address, project: id });
}
