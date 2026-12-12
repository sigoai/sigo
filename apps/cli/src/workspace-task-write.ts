import { randomUUID } from "node:crypto";

import {
  replicaMutationSchema,
  type ReplicaMutation,
} from "@sigo/host-daemon/workspace-replica-contract";
import {
  COMMENT_TASK_MUTATION,
  CREATE_TASK_MUTATION,
  UPDATE_TASK_MUTATION,
  commentTaskResultSchema,
  createTaskResultSchema,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { Workspace } from "@sigo/workspaces/contract";

import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { referenceControlCharacters } from "./reference-grammar.ts";
import { readTaskReference } from "./task-command.ts";
import {
  readCatalog,
  selectWorkspace,
  submitWorkspaceMutation,
  workspaceRequest,
  workspaceSelector,
  type WorkspaceFlags,
} from "./workspace-command.ts";

export type TaskWriteFlags = WorkspaceFlags & { noWait: boolean };
export type TaskFields = TaskWriteFlags & {
  status: string | undefined;
  priority: string | undefined;
  owner: string | undefined;
  dueDate: string | undefined;
};

type Operation = "create" | "edit" | "close" | "comment";

function assertCanWrite(workspace: Workspace) {
  if (workspace.role === "guest")
    throw new CliFailure("usage", "Guests can only view this Workspace.", "sigo task list");
}

async function readStatuses(context: CliContext, id: string) {
  const result = await workspaceRequest(context, { action: "task_list", id, filters: {} });
  if (result.type !== "task_list")
    throw new CliFailure("failed", "Could not read Task statuses.", "sigo task list");
  return result.statuses;
}

async function taskFields(context: CliContext, workspace: Workspace, flags: TaskFields) {
  let statusId: string | undefined;
  if (flags.status !== undefined) {
    const value = flags.status.trim().toLowerCase();
    const statuses = await readStatuses(context, workspace.id);
    const [match, second] = statuses.filter(
      (entry) => entry.id.toLowerCase() === value || entry.name.toLowerCase() === value,
    );
    if (!match || second)
      throw new CliFailure(
        "usage",
        "Use an unambiguous Task status name or ID.",
        "sigo task list --json",
      );
    statusId = match.id;
  }
  return {
    ...(statusId !== undefined && { statusId }),
    ...(flags.owner !== undefined && {
      ownerId: flags.owner === "unassigned" ? null : flags.owner,
    }),
    ...(flags.priority !== undefined && { priority: flags.priority.toLowerCase() }),
    ...(flags.dueDate !== undefined && {
      dueDate: flags.dueDate === "none" ? null : flags.dueDate,
    }),
  };
}

function completedStatus(statuses: readonly TaskStatusRow[]) {
  const completed = statuses.filter((status) => status.category === "completed");
  return (
    completed.find((status) => status.anchor === "accepted") ??
    completed.sort((left, right) => left.position - right.position)[0]
  );
}

async function writeTask(
  context: CliContext,
  workspace: Workspace,
  flags: TaskWriteFlags,
  operation: Operation,
  type: ReplicaMutation["type"],
  payload: { id: string } & Record<string, unknown>,
) {
  const parsed = replicaMutationSchema.safeParse({ mutationId: randomUUID(), type, payload });
  if (!parsed.success)
    throw new CliFailure(
      "usage",
      "Invalid Task fields. Check the supported values.",
      `sigo task ${operation} --help`,
    );
  const reply = await submitWorkspaceMutation(context, workspace.id, parsed.data, {
    wait: !flags.noWait,
  });
  const result = {
    type: "task_write" as const,
    operation,
    id: payload.id,
    mutationId: reply.mutationId,
  };
  if (reply.queued) {
    await context.output.result(
      { ...result, queued: true },
      `Queued Task ${operation} (${payload.id}).`,
    );
    return;
  }
  if (operation === "comment") {
    const { comment } = commentTaskResultSchema.parse(reply.result);
    await context.output.result({ ...result, queued: false, comment }, "Task comment posted.");
  } else {
    const { task } = createTaskResultSchema.parse(reply.result);
    const title = task.title.replaceAll(referenceControlCharacters, " ");
    await context.output.result(
      { ...result, queued: false, task },
      `${task.identifier ?? task.id}  ${title}`,
    );
  }
}

export async function createTask(context: CliContext, flags: TaskFields, title: string) {
  const catalog = await readCatalog(context);
  const workspace = await selectWorkspace(context, catalog, workspaceSelector(catalog, flags));
  assertCanWrite(workspace);
  await writeTask(context, workspace, flags, "create", CREATE_TASK_MUTATION, {
    id: randomUUID(),
    title,
    ...(await taskFields(context, workspace, flags)),
  });
}

export async function editTask(
  context: CliContext,
  flags: TaskFields & { title: string | undefined },
  selector: string,
) {
  const { workspace, task } = await readTaskReference(context, flags, selector);
  assertCanWrite(workspace);
  const fields = {
    ...(await taskFields(context, workspace, flags)),
    ...(flags.title !== undefined && { title: flags.title }),
  };
  if (!Object.keys(fields).length)
    throw new CliFailure(
      "usage",
      "Provide at least one Task field to edit.",
      "sigo task edit --help",
    );
  await writeTask(context, workspace, flags, "edit", UPDATE_TASK_MUTATION, {
    id: task.id,
    ...fields,
  });
}

export async function closeTask(context: CliContext, flags: TaskWriteFlags, selector: string) {
  const { workspace, task } = await readTaskReference(context, flags, selector);
  assertCanWrite(workspace);
  const status = completedStatus(await readStatuses(context, workspace.id));
  if (!status)
    throw new CliFailure(
      "usage",
      "This Workspace has no completed Task status.",
      "sigo task list --json",
    );
  await writeTask(context, workspace, flags, "close", UPDATE_TASK_MUTATION, {
    id: task.id,
    statusId: status.id,
  });
}

export async function commentTask(
  context: CliContext,
  flags: TaskWriteFlags,
  selector: string,
  body: string,
) {
  const { workspace, task } = await readTaskReference(context, flags, selector);
  assertCanWrite(workspace);
  await writeTask(context, workspace, flags, "comment", COMMENT_TASK_MUTATION, {
    id: randomUUID(),
    taskId: task.id,
    body,
  });
}
