import {
  GET_DOCUMENT_QUERY,
  LIST_DOCUMENTS_QUERY,
  workspaceDocumentListItemSchema,
  workspaceDocumentSchema,
} from "@sigo/documents/contract";
import {
  replicaTaskListRowSchema,
  type ReplicaProjectOperation,
  type WorkspaceOperation,
  type WorkspaceReplicaRead,
  type WorkspaceReplicaReply,
} from "@sigo/host-daemon/workspace-replica-contract";
import { resolveTaskByIdentifier } from "@sigo/tasks/client";
import {
  TASKS_COLLECTION,
  GET_TASK_CONTEXT_QUERY,
  TASK_STATUSES_COLLECTION,
  selectTaskRows,
  taskRowSchema,
  taskContextSchema,
  taskProjectProgress,
  taskStatusRowSchema,
} from "@sigo/tasks/contract";
import { createWorkspaceHttpClient } from "@sigo/workspaces/client";
import {
  WORKSPACES_PATH,
  PROJECTS_COLLECTION,
  matchingWorkspaceProjects,
  sortWorkspaceProjects,
  workspaceProjectSchema,
  workspaceListSchema,
  workspaceMutateOutputSchema,
  workspacePullOutputSchema,
  type Workspace,
} from "@sigo/workspaces/contract";
import { z } from "zod";

import { resolveAccount } from "./account-session.ts";
import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { referenceControlCharacters } from "./reference-grammar.ts";
import { readWorkspaceDefault, saveWorkspaceDefault } from "./workspace-default.ts";

type LiveReply<T> = T extends { cache: unknown } ? Omit<T, "cache"> & { cache: null } : T;
export type WorkspaceReply = WorkspaceReplicaReply | LiveReply<WorkspaceReplicaReply>;
type WorkspaceAccount = Awaited<ReturnType<typeof resolveAccount>>;

export async function resolveLiveTask(
  context: CliContext,
  identifier: string,
  workspaceId?: string,
) {
  const { service, credential } = await resolveAccount(context);
  return resolveTaskByIdentifier({
    serviceOrigin: service.origin,
    identifier,
    workspaceId,
    getToken: () => credential.bearer,
    fetch: (request, init) =>
      fetch(request, { ...init, redirect: "error", signal: AbortSignal.timeout(5000) }),
  });
}

export function workspaceHttpClient(account: WorkspaceAccount, workspaceId: string) {
  return createWorkspaceHttpClient({
    workspaceId,
    serviceOrigin: account.service.origin,
    getToken: () => account.credential.bearer,
  });
}

export async function liveWorkspaces({ service, credential }: WorkspaceAccount) {
  const response = await fetch(new URL(WORKSPACES_PATH, service), {
    headers: { Authorization: `Bearer ${credential.bearer}` },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (response.status === 401)
    throw new CliFailure("sign_in_required", "Sign in to your Sigo account.", "sigo login");
  if (!response.ok) throw new Error("Service could not read Workspaces.");
  return workspaceListSchema.parse(await response.json());
}

async function readLiveWorkspaceCollections(account: WorkspaceAccount, workspaceId: string) {
  const response = workspacePullOutputSchema.parse(
    await workspaceHttpClient(account, workspaceId).pull(
      { sinceSeq: 0 },
      { signal: AbortSignal.timeout(5000) },
    ),
  );
  if (response.mode !== "snapshot")
    throw new Error("Service returned an incomplete Workspace snapshot.");
  return (collection: string) =>
    response.collections.find((entry) => entry.collection === collection)?.items ?? [];
}

async function readLiveProjects(
  account: WorkspaceAccount,
  workspace: Workspace,
  action: ReplicaProjectOperation,
): Promise<WorkspaceReply> {
  const rows = await readLiveWorkspaceCollections(account, workspace.id);
  const projects = rows(PROJECTS_COLLECTION).map((entry) => workspaceProjectSchema.parse(entry));
  if (action.action === "project_list")
    return {
      type: "project_list",
      workspace,
      projects: sortWorkspaceProjects(projects.filter(({ deletedAt }) => deletedAt === null)),
      cache: null,
    };
  const [project, another] = matchingWorkspaceProjects(projects, action.reference);
  if (!project || another)
    throw new CliFailure(
      "usage",
      "No unique Project matches that reference. Use a Project ID from the list.",
      "sigo project list",
    );
  const tasks = rows(TASKS_COLLECTION).map((entry) => taskRowSchema.parse(entry));
  const statuses = rows(TASK_STATUSES_COLLECTION).map((entry) => taskStatusRowSchema.parse(entry));
  return {
    type: "project_view",
    workspace,
    project,
    progress: taskProjectProgress(project.id, tasks, statuses),
    cache: null,
  };
}

async function readLiveTasks(
  account: WorkspaceAccount,
  workspace: Workspace,
  action: Extract<WorkspaceReplicaRead, { action: "task_list" | "task_view" }>,
): Promise<WorkspaceReply> {
  if (action.action === "task_view") {
    const { result } = await workspaceHttpClient(account, workspace.id).query(
      {
        type: GET_TASK_CONTEXT_QUERY,
        payload:
          action.taskId === undefined ? { number: action.number } : { taskId: action.taskId },
      },
      { signal: AbortSignal.timeout(5000) },
    );
    const detail = taskContextSchema.nullable().parse(result);
    if (!detail) throw new CliFailure("usage", "No Task matches that reference.", "sigo task list");
    return { type: "task_view", workspace, ...detail, cache: null };
  }
  const rows = await readLiveWorkspaceCollections(account, workspace.id);
  const statuses = rows(TASK_STATUSES_COLLECTION).map((entry) => taskStatusRowSchema.parse(entry));
  const tasks = rows(TASKS_COLLECTION).map((entry) => taskRowSchema.parse(entry));
  return {
    type: "task_list",
    workspace,
    tasks: selectTaskRows(tasks, statuses, action.filters, account.account.id).map((task) =>
      replicaTaskListRowSchema.parse(task),
    ),
    statuses,
    cache: null,
  };
}

export async function readWorkspaceHttp(
  context: CliContext,
  action: WorkspaceOperation,
): Promise<WorkspaceReply> {
  const account = await resolveAccount(context);
  try {
    const workspaces = await liveWorkspaces(account);
    const scope = [context.stateDirectory, account.service.origin, account.account.id] as const;
    if (action.action === "catalog") {
      const selected = await readWorkspaceDefault(...scope);
      const defaultId = workspaces.some((entry) => entry.id === selected) ? selected : null;
      return { type: "catalog", workspaces, defaultId, cache: null };
    }
    const workspace = workspaces.find((entry) => entry.id === action.id);
    if (!workspace)
      throw new CliFailure("usage", "That Workspace is unavailable.", "sigo workspace list");
    if (action.action === "select") {
      await saveWorkspaceDefault(...scope, workspace.id);
      return { type: "ok" };
    }
    if (action.action === "mutate") {
      if (workspace.role === "guest")
        throw new CliFailure("usage", "Guests can only view this Workspace.", "sigo task list");
      if (!action.wait)
        throw new CliFailure(
          "computer_offline",
          "Start the Computer service to queue writes with --no-wait.",
          "sigo daemon run",
        );
      const response = workspaceMutateOutputSchema.parse(
        await workspaceHttpClient(account, workspace.id).mutate(action.mutation, {
          signal: AbortSignal.timeout(5000),
        }),
      );
      if (response.mutationId !== action.mutation.mutationId)
        throw new Error("Invalid mutation acknowledgement.");
      return {
        type: "mutation",
        mutationId: response.mutationId,
        queued: false,
        result: response.result,
      };
    }
    if (action.action === "document_list" || action.action === "document_view") {
      const { result } = await workspaceHttpClient(account, workspace.id).query(
        action.action === "document_list"
          ? { type: LIST_DOCUMENTS_QUERY, payload: null }
          : { type: GET_DOCUMENT_QUERY, payload: action.documentId },
        { signal: AbortSignal.timeout(5000) },
      );
      if (action.action === "document_list") {
        return {
          type: "document_list",
          workspace,
          documents: z.array(workspaceDocumentListItemSchema).parse(result),
          cache: null,
        };
      }
      if (result === null)
        throw new CliFailure("usage", "No Document matches that reference.", "sigo document list");
      return {
        type: "document_view",
        workspace,
        document: workspaceDocumentSchema.parse(result),
        cache: null,
      };
    }
    if (action.action === "project_list" || action.action === "project_view")
      return await readLiveProjects(account, workspace, action);
    return await readLiveTasks(account, workspace, action);
  } catch (error) {
    if (error instanceof CliFailure) throw error;
    if (action.action === "mutate") {
      if (error instanceof Error && "code" in error && typeof error.code === "string") {
        if (error.code === "GUEST_READ_ONLY")
          throw new CliFailure("usage", "Guests can only view this Workspace.", "sigo task list");
        if (["INVALID_MUTATION", "CONFLICT", "NOT_FOUND", "FORBIDDEN"].includes(error.code))
          throw new CliFailure(
            "usage",
            action.mutation.type.startsWith("projects.")
              ? error.message.replaceAll(referenceControlCharacters, " ")
              : "The Service rejected the Workspace write. Check the inputs and current data.",
            action.mutation.type.startsWith("projects.") ? "sigo project list" : "sigo task list",
          );
        if (error.code === "UNAUTHORIZED")
          throw new CliFailure("sign_in_required", "Sign in to your Sigo account.", "sigo login");
      }
      throw new CliFailure(
        "failed",
        "Could not confirm the Workspace write. Check current data before retrying.",
        "sigo task list",
        action.mutation.mutationId,
      );
    }
    throw new CliFailure(
      "failed",
      "Could not read your Workspace from the Service.",
      "sigo workspace list",
    );
  }
}
