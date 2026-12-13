import { randomUUID } from "node:crypto";

import type { ReplicaMutation } from "@sigo/host-daemon/workspace-replica-contract";
import {
  CREATE_PROJECT_MUTATION,
  DELETE_PROJECT_MUTATION,
  RESTORE_PROJECT_MUTATION,
  PROJECT_STATUS_LABELS,
  UPDATE_PROJECT_MUTATION,
  createProjectInputSchema,
  deletedProjectMessage,
  projectLinkReference,
  projectMutationResultSchema,
  updateProjectInputSchema,
  type Workspace,
  type WorkspaceProject,
} from "@sigo/workspaces/contract";

import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { confirmChange } from "./prompt.ts";
import { canChooseReference, chooseReference } from "./reference-command.ts";
import { referenceControlCharacters } from "./reference-grammar.ts";
import { openWorkspaceWeb, type WebFlags } from "./resource-web.ts";
import {
  cacheText,
  readCatalog,
  selectWorkspace,
  submitWorkspaceMutation,
  workspaceRequest,
  workspaceRoleText,
  workspaceSelector,
  type WorkspaceFlags,
} from "./workspace-command.ts";

export type ProjectFields = WorkspaceFlags & {
  noWait: boolean;
  summary: string | undefined;
  icon: string | undefined;
  color: string | undefined;
  status: string | undefined;
  lead: string | undefined;
  targetDate: string | undefined;
  repository: string | undefined;
};

function display(value: string) {
  return value.replaceAll(referenceControlCharacters, " ");
}

async function currentWorkspace(context: CliContext, flags: WorkspaceFlags) {
  const catalog = await readCatalog(context);
  return selectWorkspace(context, catalog, workspaceSelector(catalog, flags));
}

async function readProject(context: CliContext, flags: WorkspaceFlags, selector?: string) {
  const next = "sigo project list";
  const reference = selector?.trim();
  if (
    reference !== undefined
      ? !reference || reference.length > 256
      : !canChooseReference(context.output.json)
  )
    throw new CliFailure("usage", "Enter a Project name, ID, or short reference.", next);
  const workspace = await currentWorkspace(context, flags);
  const result = await workspaceRequest(context, {
    action: "project_view",
    id: workspace.id,
    reference: reference ?? (await chooseProject(context, workspace.id)),
  });
  if (result.type !== "project_view")
    throw new CliFailure("failed", "Could not read the Project.", "sigo project list");
  return result;
}

async function chooseProject(context: CliContext, workspaceId: string) {
  const next = "sigo project list";
  const list = await workspaceRequest(context, { action: "project_list", id: workspaceId });
  if (list.type !== "project_list")
    throw new CliFailure("failed", "Could not read Projects.", next);
  return chooseReference(
    "Project",
    list.projects.map((project) => ({
      value: project.id,
      label: display(project.name),
      hint: projectLinkReference(project),
    })),
    next,
  );
}

function projectLine(project: WorkspaceProject) {
  return `${project.shortId}  ${display(project.name)}  ${PROJECT_STATUS_LABELS[project.status]}`;
}

export async function projectList(context: CliContext, flags: WorkspaceFlags) {
  const workspace = await currentWorkspace(context, flags);
  const result = await workspaceRequest(context, { action: "project_list", id: workspace.id });
  if (result.type !== "project_list")
    throw new CliFailure("failed", "Could not read Projects.", "sigo project list");
  await context.output.result(
    result,
    [
      `${display(result.workspace.name)} (${result.workspace.key})`,
      workspaceRoleText(result.workspace),
      "",
      ...(result.projects.length ? result.projects.map(projectLine) : ["No Projects."]),
      "",
      cacheText(result.cache),
    ].join("\n"),
    true,
  );
}

export async function projectView(
  context: CliContext,
  flags: WorkspaceFlags & WebFlags,
  selector?: string,
) {
  const result = await readProject(context, flags, selector);
  const { project } = result;
  if (flags.web)
    return openWorkspaceWeb(context, result.workspace.id, {
      kind: "project",
      id: projectLinkReference(project),
    });
  const brief = project.briefMarkdown.split("\n").map(display).join("\n");
  await context.output.result(
    result,
    [
      projectLine(project),
      workspaceRoleText(result.workspace),
      project.deletedAt !== null ? display(deletedProjectMessage(project)) : "",
      project.deletedAt !== null ? `Deleted: ${new Date(project.deletedAt).toISOString()}` : "",
      project.summary ? display(project.summary) : "",
      project.icon ? `Icon: ${project.icon}` : "",
      `Color: ${project.color}`,
      project.leadAccountId ? `Lead: ${display(project.leadAccountId)}` : "",
      project.targetDate ? `Target date: ${project.targetDate}` : "",
      project.repositories.length ? `Repositories: ${project.repositories.join(", ")}` : "",
      result.progress ? `Progress: ${result.progress.completed} of ${result.progress.total}` : "",
      brief ? `\n${brief}\n` : "",
      cacheText(result.cache),
    ]
      .filter(Boolean)
      .join("\n"),
    true,
  );
}

function optionalValue(value: string) {
  return value.trim().toLowerCase() === "none" ? null : value;
}

function metadata(flags: ProjectFields) {
  return {
    ...(flags.summary !== undefined && { summary: flags.summary }),
    ...(flags.icon !== undefined && { icon: optionalValue(flags.icon) }),
    ...(flags.color !== undefined && { color: flags.color.trim().toLowerCase() }),
    ...(flags.status !== undefined && {
      status: flags.status
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, "_"),
    }),
    ...(flags.lead !== undefined && { leadAccountId: optionalValue(flags.lead) }),
    ...(flags.targetDate !== undefined && { targetDate: optionalValue(flags.targetDate) }),
    ...(flags.repository !== undefined && {
      repositories: optionalValue(flags.repository) === null ? [] : flags.repository.split(","),
    }),
  };
}

function assertCanWrite(workspace: Workspace) {
  if (workspace.role === "guest")
    throw new CliFailure("usage", "Guests can only view this Workspace.", "sigo project list");
}

const projectOperations = {
  [CREATE_PROJECT_MUTATION]: "create",
  [UPDATE_PROJECT_MUTATION]: "edit",
  [DELETE_PROJECT_MUTATION]: "delete",
  [RESTORE_PROJECT_MUTATION]: "restore",
} as const;

async function writeProject(
  context: CliContext,
  workspace: Workspace,
  mutation: Extract<ReplicaMutation, { type: keyof typeof projectOperations }>,
  wait: boolean,
) {
  const reply = await submitWorkspaceMutation(context, workspace.id, mutation, { wait });
  const operation = projectOperations[mutation.type];
  const result = {
    type: "project_write",
    operation,
    id: mutation.payload.id,
    mutationId: reply.mutationId,
  } as const;
  if (reply.queued) {
    await context.output.result(
      { ...result, queued: true },
      `Queued Project ${operation} (${result.id}).`,
    );
    return;
  }
  const { project } = projectMutationResultSchema.parse(reply.result);
  const line =
    operation === "delete"
      ? display(deletedProjectMessage(project))
      : operation === "restore"
        ? `Restored ${display(project.name)}.`
        : projectLine(project);
  await context.output.result({ ...result, queued: false, project }, line);
}

export async function projectCreate(context: CliContext, flags: ProjectFields, name: string) {
  const workspace = await currentWorkspace(context, flags);
  assertCanWrite(workspace);
  const payload = createProjectInputSchema.safeParse({
    id: randomUUID(),
    name,
    ...metadata(flags),
  });
  if (!payload.success)
    throw new CliFailure(
      "usage",
      "Check the Project name and metadata.",
      "sigo project create --help",
    );
  await writeProject(
    context,
    workspace,
    {
      mutationId: randomUUID(),
      type: CREATE_PROJECT_MUTATION,
      payload: payload.data,
    },
    !flags.noWait,
  );
}

export async function projectEdit(
  context: CliContext,
  flags: ProjectFields & { name: string | undefined },
  selector: string,
) {
  const { project, workspace } = await readProject(context, flags, selector);
  assertCanWrite(workspace);
  const fields = {
    ...metadata(flags),
    ...(flags.name !== undefined && { name: flags.name }),
  };
  if (!Object.keys(fields).length)
    throw new CliFailure(
      "usage",
      "Provide at least one Project field to edit.",
      "sigo project edit --help",
    );
  const payload = updateProjectInputSchema.safeParse({ id: project.id, ...fields });
  if (!payload.success)
    throw new CliFailure(
      "usage",
      "Check the Project name and metadata.",
      "sigo project edit --help",
    );
  await writeProject(
    context,
    workspace,
    {
      mutationId: randomUUID(),
      type: UPDATE_PROJECT_MUTATION,
      payload: payload.data,
    },
    !flags.noWait,
  );
}

type ProjectLifecycleFlags = WorkspaceFlags & { noWait: boolean };

export async function projectDelete(
  context: CliContext,
  flags: ProjectLifecycleFlags & { yes: boolean },
  selector: string,
) {
  const { project, workspace } = await readProject(context, flags, selector);
  assertCanWrite(workspace);
  await confirmChange(
    flags.yes,
    `Delete ${display(project.name)}? It can be restored for 30 days.`,
    `sigo project delete ${project.shortId} --workspace ${workspace.id}`,
  );
  await writeProject(
    context,
    workspace,
    { mutationId: randomUUID(), type: DELETE_PROJECT_MUTATION, payload: { id: project.id } },
    !flags.noWait,
  );
}

export async function projectRestore(
  context: CliContext,
  flags: ProjectLifecycleFlags,
  selector: string,
) {
  const { project, workspace } = await readProject(context, flags, selector);
  assertCanWrite(workspace);
  await writeProject(
    context,
    workspace,
    { mutationId: randomUUID(), type: RESTORE_PROJECT_MUTATION, payload: { id: project.id } },
    !flags.noWait,
  );
}
