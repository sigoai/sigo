import { buildRouteMap } from "@stricli/core";

import { command, textFlag, web, yes, type NoFlags } from "./app-common.ts";
import type { WebFlags } from "./resource-web.ts";
import type { TaskFlags } from "./task-command.ts";
import type { WorkspaceFlags } from "./workspace-command.ts";
import type { DocumentCreateFlags, DocumentEditFlags } from "./workspace-document-command.ts";
import type { ProjectFields } from "./workspace-project-command.ts";
import type { TaskFields, TaskWriteFlags } from "./workspace-task-write.ts";

const workspaceFlag = {
  ...textFlag("Workspace key, name or ID."),
  optional: true,
} as const;
const workspaceWriteFlags = {
  workspace: workspaceFlag,
  noWait: {
    kind: "boolean",
    default: false,
    brief: "Queue the write without waiting for the Service.",
  },
} as const;

const workspaceTarget = {
  kind: "tuple",
  parameters: [{ ...workspaceFlag, placeholder: "workspace" }],
} as const;

export const workspace = buildRouteMap({
  docs: { brief: "Browse Workspaces and select a default." },
  routes: {
    list: command<NoFlags>(
      "List Workspaces from the local replica.",
      () => import("./workspace-command.ts").then((module) => module.workspaceList),
      { flags: {} },
    ),
    use: command<{ workspace: string | undefined }, [string?]>(
      "Save the default Workspace.",
      () => import("./workspace-command.ts").then((module) => module.workspaceUse),
      { flags: { workspace: workspaceFlag }, positional: workspaceTarget },
    ),
    view: command<WorkspaceFlags & WebFlags, [string?]>(
      "Show Workspace details from the local replica.",
      () => import("./workspace-command.ts").then((module) => module.workspaceView),
      { flags: { workspace: workspaceFlag, web }, positional: workspaceTarget },
    ),
  },
});

const taskArgument = { ...textFlag("Task number, such as PAY-41."), placeholder: "task" } as const;
const taskFields = {
  ...workspaceWriteFlags,
  status: { ...textFlag("Status name or ID."), optional: true },
  priority: { ...textFlag("Task priority."), optional: true },
  owner: { ...textFlag("Owner account ID, or unassigned."), optional: true },
  dueDate: { ...textFlag("Due date in YYYY-MM-DD format, or none."), optional: true },
} as const;

export const task = buildRouteMap({
  docs: { brief: "Read and write Workspace Tasks." },
  routes: {
    list: command<TaskFlags>(
      "List Tasks from the local replica.",
      () => import("./task-command.ts").then((module) => module.taskList),
      {
        flags: {
          workspace: workspaceFlag,
          status: { ...textFlag("Status name or ID."), optional: true },
          priority: { ...textFlag("Task priority."), optional: true },
          owner: { ...textFlag("Owner account ID, me, or unassigned."), optional: true },
          search: { ...textFlag("Search Task numbers, titles and descriptions."), optional: true },
        },
      },
    ),
    view: command<WorkspaceFlags & WebFlags, [string?]>(
      "Show a Task by its number, such as PAY-41.",
      () => import("./task-command.ts").then((module) => module.taskView),
      {
        flags: { workspace: workspaceFlag, web },
        positional: {
          kind: "tuple",
          parameters: [{ ...taskArgument, optional: true }],
        },
      },
    ),
    create: command<TaskFields, [string]>(
      "Create a Task in a Workspace.",
      () => import("./workspace-task-write.ts").then((module) => module.createTask),
      {
        flags: taskFields,
        positional: {
          kind: "tuple",
          parameters: [{ ...textFlag("Task title."), placeholder: "title" }],
        },
      },
    ),
    edit: command<TaskFields & { title: string | undefined }, [string]>(
      "Edit Task fields.",
      () => import("./workspace-task-write.ts").then((module) => module.editTask),
      {
        flags: { ...taskFields, title: { ...textFlag("New Task title."), optional: true } },
        positional: { kind: "tuple", parameters: [taskArgument] },
      },
    ),
    close: command<TaskWriteFlags, [string]>(
      "Move a Task to a completed status.",
      () => import("./workspace-task-write.ts").then((module) => module.closeTask),
      { flags: workspaceWriteFlags, positional: { kind: "tuple", parameters: [taskArgument] } },
    ),
    comment: command<TaskWriteFlags, [string, string]>(
      "Post a comment on a Task.",
      () => import("./workspace-task-write.ts").then((module) => module.commentTask),
      {
        flags: workspaceWriteFlags,
        positional: {
          kind: "tuple",
          parameters: [taskArgument, { ...textFlag("Comment text."), placeholder: "text" }],
        },
      },
    ),
  },
});

const documentArgument = {
  ...textFlag("Document ID or unique title."),
  placeholder: "document",
} as const;
const documentTarget = { kind: "tuple", parameters: [documentArgument] } as const;
export const document = buildRouteMap({
  docs: { brief: "Read and edit Workspace Documents." },
  routes: {
    list: command<WorkspaceFlags>(
      "List Documents in a Workspace.",
      () => import("./workspace-document-command.ts").then((module) => module.documentList),
      { flags: { workspace: workspaceFlag } },
    ),
    view: command<WorkspaceFlags & WebFlags, [string?]>(
      "Print a Document as Markdown.",
      () => import("./workspace-document-command.ts").then((module) => module.documentView),
      {
        flags: { workspace: workspaceFlag, web },
        positional: { kind: "tuple", parameters: [{ ...documentArgument, optional: true }] },
      },
    ),
    create: command<DocumentCreateFlags, [string]>(
      "Create an empty Document.",
      () => import("./workspace-document-command.ts").then((module) => module.documentCreate),
      {
        flags: {
          ...workspaceWriteFlags,
          parent: { ...textFlag("Parent Document ID or unique title."), optional: true },
        },
        positional: {
          kind: "tuple",
          parameters: [{ ...textFlag("Document title."), placeholder: "title" }],
        },
      },
    ),
    edit: command<DocumentEditFlags, [string]>(
      "Edit the Document in your editor or read Markdown from standard input.",
      () => import("./workspace-document-command.ts").then((module) => module.documentEdit),
      {
        flags: {
          workspace: workspaceFlag,
          stdin: {
            kind: "boolean",
            default: false,
            brief: "Read the Markdown from standard input.",
          },
        },
        positional: documentTarget,
      },
    ),
  },
});

const projectArgument = {
  ...textFlag("Project name, ID, or short reference."),
  placeholder: "project",
} as const;
const projectFields = {
  ...workspaceWriteFlags,
  summary: { ...textFlag("One-line Project summary."), optional: true },
  icon: { ...textFlag("Project icon name, or none."), optional: true },
  color: { ...textFlag("Project color token (tile-1 to tile-4)."), optional: true },
  status: {
    ...textFlag("Backlog, Planned, In progress, Paused, Completed, or Canceled."),
    optional: true,
  },
  lead: { ...textFlag("Lead Account ID, or none."), optional: true },
  targetDate: { ...textFlag("Target date in YYYY-MM-DD format, or none."), optional: true },
  repository: {
    ...textFlag("Comma-separated Git remotes, or none. The first remote is the default."),
    optional: true,
  },
} as const;
export const project = buildRouteMap({
  docs: { brief: "Read and write Workspace Projects." },
  routes: {
    list: command<WorkspaceFlags>(
      "List Projects from the local replica.",
      () => import("./workspace-project-command.ts").then((module) => module.projectList),
      { flags: { workspace: workspaceFlag } },
    ),
    view: command<WorkspaceFlags & WebFlags, [string?]>(
      "Show a Project and its Markdown brief.",
      () => import("./workspace-project-command.ts").then((module) => module.projectView),
      {
        flags: { workspace: workspaceFlag, web },
        positional: { kind: "tuple", parameters: [{ ...projectArgument, optional: true }] },
      },
    ),
    create: command<ProjectFields, [string]>(
      "Create a Project in a Workspace.",
      () => import("./workspace-project-command.ts").then((module) => module.projectCreate),
      {
        flags: projectFields,
        positional: {
          kind: "tuple",
          parameters: [{ ...textFlag("Project name."), placeholder: "name" }],
        },
      },
    ),
    edit: command<ProjectFields & { name: string | undefined }, [string]>(
      "Edit a Project's metadata.",
      () => import("./workspace-project-command.ts").then((module) => module.projectEdit),
      {
        flags: { ...projectFields, name: { ...textFlag("New Project name."), optional: true } },
        positional: { kind: "tuple", parameters: [projectArgument] },
      },
    ),
    delete: command<WorkspaceFlags & { noWait: boolean; yes: boolean }, [string]>(
      "Delete a Project. It can be restored for 30 days.",
      () => import("./workspace-project-command.ts").then((module) => module.projectDelete),
      {
        flags: { ...workspaceWriteFlags, yes },
        positional: { kind: "tuple", parameters: [projectArgument] },
      },
    ),
    restore: command<WorkspaceFlags & { noWait: boolean }, [string]>(
      "Restore a deleted Project.",
      () => import("./workspace-project-command.ts").then((module) => module.projectRestore),
      {
        flags: workspaceWriteFlags,
        positional: { kind: "tuple", parameters: [projectArgument] },
      },
    ),
  },
});
