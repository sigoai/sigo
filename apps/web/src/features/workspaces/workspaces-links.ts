import { documentLinkReference } from "@sigo/documents/contract";
import {
  projectLinkReference,
  workspaceBrowserSearch,
  type WorkspaceBrowserResource,
} from "@sigo/workspaces/contract";
import { z } from "zod";

// The shared Workspaces view (ADR-0033, decision 0069) opens over the workbench main area through the `workspaces` search param,
// so the sidebar and the open computer stay mounted. `?workspaces=open` shows the first Workspace; `?workspaces=<id>` a given one.
// Kept apart from `space`, which names the local Space in the workbench. `workspaceSettings` opens the Workspace
// settings dialog (decision 0074) for the shown Workspace on the selected settings page.

/** `workspaces` value that opens the view without naming a Workspace. */
export const WORKSPACES_OPEN = "open";

/** Workspace settings pages that can be opened, including Statuses. */
export const WORKSPACE_SETTINGS_PAGES = [
  "general",
  "members",
  "statuses",
  "labels",
  "lark",
] as const;
export type WorkspaceSettingsPage = (typeof WORKSPACE_SETTINGS_PAGES)[number];

function withoutWorkspaceContent(previous: Record<string, unknown>): Record<string, unknown> {
  const {
    workspaceSettings: _workspaceSettings,
    task: _task,
    taskComment: _taskComment,
    taskLabel: _taskLabel,
    taskStatus: _taskStatus,
    taskView: _taskView,
    find: _find,
    document: _document,
    documentComment: _documentComment,
    design: _design,
    project: _project,
    tab: _tab,
    explainers: _explainers,
    sharedExplainer: _sharedExplainer,
    ...rest
  } = previous;
  return rest;
}

const workspaceSearchId = z
  .preprocess(
    (value) => (typeof value === "number" || typeof value === "boolean" ? String(value) : value),
    z.string().min(1).max(256),
  )
  .optional()
  .catch(undefined);

export const workspaceBrowserSearchSchema = z.object({
  workspaces: workspaceSearchId,
  workspaceSettings: z.enum(WORKSPACE_SETTINGS_PAGES).optional().catch(undefined),
  task: workspaceSearchId,
  /** The comment of the open Task to go to. */
  taskComment: workspaceSearchId,
  taskLabel: z.string().min(1).max(64).optional().catch(undefined),
  taskStatus: z.string().min(1).max(64).optional().catch(undefined),
  taskView: z.string().min(1).max(64).optional().catch(undefined),
  /** The text of `Find in view` in the Task list. */
  find: workspaceSearchId,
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

/** Opens the Workspaces view on the current page, optionally on one Workspace; switching Workspaces closes Workspace settings. */
export function workspacesLink(workspaceId: string = WORKSPACES_OPEN) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...withoutWorkspaceContent(previous),
      workspaces: workspaceId,
    }),
  } as const;
}

/** Opens All tasks with one label applied, clearing the previous Workspace view. */
export function workspaceLabelTasksLink(workspaceId: string, labelId: string) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...withoutWorkspaceContent(previous),
      workspaces: workspaceId,
      taskLabel: labelId,
    }),
  } as const;
}

/** Opens one View of the Task list, or without an id the one opened last, and finds `findText` in it. */
export function taskViewLink(
  workspaceId: string,
  viewId: string | undefined,
  findText: string = "",
) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...withoutWorkspaceContent(previous),
      workspaces: workspaceId,
      ...(viewId && { taskView: viewId }),
      ...(findText && { find: findText }),
    }),
  } as const;
}

/** Keeps the text of `Find in view` in the address. Each letter replaces the last one in the history. */
export function findInViewLink(findText: string) {
  return {
    to: ".",
    replace: true,
    search: ({ find: _find, ...rest }: Record<string, unknown>) => ({
      ...rest,
      ...(findText && { find: findText }),
    }),
  } as const;
}

/** Opens All tasks with one status applied, clearing the previous Workspace view. */
export function workspaceStatusTasksLink(workspaceId: string, statusId: string) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...withoutWorkspaceContent(previous),
      workspaces: workspaceId,
      taskStatus: statusId,
    }),
  } as const;
}

/** Opens Workspace settings on `page` for the Workspace the view shows. */
export function workspaceSettingsLink(page: WorkspaceSettingsPage = "general") {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({ ...previous, workspaceSettings: page }),
  } as const;
}

/** Opens the Members directory for the given Workspace while preserving the active resource underneath. */
export function workspaceMembersLink(workspaceId: string) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...previous,
      workspaces: workspaceId,
      workspaceSettings: "members" as const,
    }),
  } as const;
}

/** Closes Workspace settings and stays on the Workspaces view. */
export function closeWorkspaceSettingsLink() {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => {
      const { workspaceSettings: _workspaceSettings, ...rest } = previous;
      return rest;
    },
  } as const;
}

/**
 * Opens one Task inside the given Workspace while keeping the workbench mounted underneath, at one of its
 * comments if `commentId` names it.
 */
export function taskLink(workspaceId: string, taskKey: string, commentId?: string) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...withoutWorkspaceContent(previous),
      ...workspaceBrowserSearch(workspaceId, { kind: "task", id: taskKey }),
      ...(commentId && { taskComment: commentId }),
      ...(previous.workspaces === workspaceId &&
        typeof previous.taskLabel === "string" && {
          taskLabel: previous.taskLabel,
        }),
      ...(previous.workspaces === workspaceId &&
        typeof previous.taskStatus === "string" && {
          taskStatus: previous.taskStatus,
        }),
      ...(previous.workspaces === workspaceId &&
        typeof previous.taskView === "string" && {
          taskView: previous.taskView,
        }),
      ...(previous.workspaces === workspaceId &&
        previous.find !== undefined && { find: previous.find }),
    }),
  } as const;
}

/** Opens a Project or Document inside the Workspace while keeping the workbench mounted. */
export function workspaceResourceLink(
  workspaceId: string,
  resource: { readonly kind: "project" | "document"; readonly id: string },
) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...withoutWorkspaceContent(previous),
      ...workspaceBrowserSearch(workspaceId, resource),
    }),
  } as const;
}

export function projectsLink(workspaceId: string) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...withoutWorkspaceContent(previous),
      workspaces: workspaceId,
      tab: "projects" as const,
    }),
  } as const;
}

export function documentsLink(workspaceId: string) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...withoutWorkspaceContent(previous),
      workspaces: workspaceId,
      tab: "documents" as const,
    }),
  } as const;
}

export function workspaceExplainersLink(workspaceId: string, sharedExplainer?: string) {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => ({
      ...withoutWorkspaceContent(previous),
      workspaces: workspaceId,
      tab: "explainers" as const,
      ...(sharedExplainer && { sharedExplainer }),
    }),
  } as const;
}

export function workspaceTabLink(
  workspaceId: string,
  tab: "Tasks" | "Projects" | "Documents" | "Explainers",
) {
  if (tab === "Explainers") return workspaceExplainersLink(workspaceId);
  if (tab === "Projects") return projectsLink(workspaceId);
  if (tab === "Documents") return documentsLink(workspaceId);
  return workspacesLink(workspaceId);
}

export function documentLink(
  workspaceId: string,
  document: string | Parameters<typeof documentLinkReference>[0],
  commentId?: string,
) {
  const id = typeof document === "string" ? document : documentLinkReference(document);
  const link = workspaceResourceLink(workspaceId, { kind: "document", id });
  return {
    ...link,
    search: (previous: Record<string, unknown>) => ({
      ...link.search(previous),
      ...(commentId && { documentComment: commentId }),
    }),
  };
}

export function projectLink(
  workspaceId: string,
  project: string | Parameters<typeof projectLinkReference>[0],
) {
  const id = typeof project === "string" ? project : projectLinkReference(project);
  return workspaceResourceLink(workspaceId, { kind: "project", id });
}

/** Closes the open Task detail and stays on the Workspace's Task list. */
export function closeTaskLink() {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => {
      const { task: _task, taskComment: _taskComment, ...rest } = previous;
      return rest;
    },
  } as const;
}

/** Leaves the Workspaces view and returns to the workbench underneath. */
export function closeWorkspacesLink() {
  return {
    to: ".",
    search: (previous: Record<string, unknown>) => {
      const { workspaces: _workspaces, ...rest } = withoutWorkspaceContent(previous);
      return rest;
    },
  } as const;
}

/** Workspace id the view should show: the requested one when listed, otherwise the first (oldest) Workspace for `open`. */
export function shownWorkspaceId(
  requested: string,
  workspaces: readonly { readonly id: string }[],
): string | undefined {
  const matched = workspaces.find(({ id }) => id === requested)?.id;
  if (matched) return matched;
  return requested === WORKSPACES_OPEN ? workspaces[0]?.id : undefined;
}
