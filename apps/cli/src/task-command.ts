import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, taskPrioritySchema } from "@sigo/tasks/contract";
import { z } from "zod";

import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { canChooseReference, chooseReference } from "./reference-command.ts";
import { referenceControlCharacters } from "./reference-grammar.ts";
import { openWorkspaceWeb, type WebFlags } from "./resource-web.ts";
import {
  cacheText,
  readCatalog,
  selectWorkspace,
  workspaceRoleText,
  workspaceRequest,
  workspaceSelector,
  type WorkspaceFlags,
} from "./workspace-command.ts";
import { resolveLiveTask } from "./workspace-http.ts";
import { parseTaskReference } from "./workspace-reference.ts";

export type TaskFlags = WorkspaceFlags & {
  status: string | undefined;
  priority: string | undefined;
  owner: string | undefined;
  search: string | undefined;
};

function display(text: string) {
  return text.replaceAll(referenceControlCharacters, " ");
}

function normalizedFilter(value: string | undefined, max: number) {
  const trimmed = value?.trim();
  if (trimmed && trimmed.length > max)
    throw new CliFailure(
      "usage",
      "A Task filter exceeds its supported length.",
      "sigo task list --help",
    );
  return trimmed || undefined;
}

export async function taskList(context: CliContext, flags: TaskFlags) {
  const priority = normalizedFilter(flags.priority, 10)?.toLowerCase();
  const parsed = taskPrioritySchema.optional().safeParse(priority);
  if (!parsed.success)
    throw new CliFailure(
      "usage",
      `Priority must be one of ${TASK_PRIORITIES.join(", ")}.`,
      "sigo task list --help",
    );

  const catalog = await readCatalog(context);
  const workspace = await selectWorkspace(context, catalog, workspaceSelector(catalog, flags));
  const result = await workspaceRequest(context, {
    action: "task_list",
    id: workspace.id,
    filters: {
      status: normalizedFilter(flags.status, 128),
      priority: parsed.data,
      owner: normalizedFilter(flags.owner, 128),
      search: normalizedFilter(flags.search, 500),
    },
  });
  if (result.type !== "task_list")
    throw new CliFailure("failed", "Could not read Tasks.", "sigo task list");
  const statuses = new Map(result.statuses.map((row) => [row.id, display(row.name)]));
  const lines = result.tasks.map(
    (row) =>
      `${row.identifier ?? row.id}  ${display(row.title)}  ${statuses.get(row.statusId) ?? ""}`,
  );
  await context.output.result(
    result,
    [
      `${display(result.workspace.name)} (${result.workspace.key})`,
      workspaceRoleText(result.workspace),
      "",
      ...(lines.length ? lines : ["No Tasks."]),
      "",
      cacheText(result.cache),
    ].join("\n"),
    true,
  );
}

export async function readTaskReference(
  context: CliContext,
  flags: WorkspaceFlags,
  selector: string,
) {
  const reference = parseTaskReference(selector) ?? z.uuid().safeParse(selector).data;
  if (!reference)
    throw new CliFailure("usage", "Use a Task number such as PAY-41 or its ID.", "sigo task list");
  const catalog = await readCatalog(context);
  const selection = workspaceSelector(catalog, flags);
  let workspaceId: string;
  let target: { number: number } | { taskId: string };
  if (typeof reference === "string") {
    workspaceId = (await selectWorkspace(context, catalog, selection)).id;
    target = { taskId: reference };
  } else {
    const matches = catalog.workspaces.filter((entry) => entry.key === reference.workspaceKey);
    const [only] = matches;
    if (only) {
      const requested = flags.workspace ?? (matches.length > 1 ? selection : undefined);
      const workspace =
        matches.length === 1 && requested === undefined
          ? only
          : await selectWorkspace(context, { ...catalog, workspaces: matches }, requested);
      workspaceId = workspace.id;
      target = { number: reference.number };
    } else if (catalog.cache === null) {
      const selected = selection && (await selectWorkspace(context, catalog, selection));
      const resolved = await resolveLiveTask(
        context,
        `${reference.workspaceKey}-${reference.number}`,
        selected ? selected.id : undefined,
      );
      if (!resolved || resolved.status !== "active")
        throw new CliFailure("usage", "No Task matches that reference.", "sigo task list");
      workspaceId = resolved.workspaceId;
      target = { taskId: resolved.taskId };
    } else {
      throw new CliFailure(
        "usage",
        "No Workspace matches that Task number.",
        "sigo workspace list",
      );
    }
  }
  const result = await workspaceRequest(context, {
    action: "task_view",
    id: workspaceId,
    ...target,
  });
  if (result.type !== "task_view")
    throw new CliFailure("failed", "Could not read the Task.", "sigo task list");
  return result;
}

async function chooseTask(context: CliContext, flags: WorkspaceFlags) {
  const next = "sigo task list";
  if (!canChooseReference(context.output.json))
    throw new CliFailure("usage", "Use a Task number such as PAY-41 or its ID.", next);
  const catalog = await readCatalog(context);
  const workspace = await selectWorkspace(context, catalog, workspaceSelector(catalog, flags));
  const list = await workspaceRequest(context, {
    action: "task_list",
    id: workspace.id,
    filters: {},
  });
  if (list.type !== "task_list") throw new CliFailure("failed", "Could not read Tasks.", next);
  const taskId = await chooseReference(
    "Task",
    list.tasks.map(({ id, identifier, title }) => ({
      value: id,
      label: display(title),
      hint: identifier ?? id,
    })),
    next,
  );
  const result = await workspaceRequest(context, { action: "task_view", id: workspace.id, taskId });
  if (result.type !== "task_view") throw new CliFailure("failed", "Could not read the Task.", next);
  return result;
}

export async function taskView(
  context: CliContext,
  flags: WorkspaceFlags & WebFlags,
  selector?: string,
) {
  const result =
    selector === undefined
      ? await chooseTask(context, flags)
      : await readTaskReference(context, flags, selector);
  const { task, status } = result;
  if (flags.web) {
    if (!task.identifier)
      throw new CliFailure(
        "failed",
        "The Service has not assigned the Task a number yet.",
        "sigo task list",
      );
    return openWorkspaceWeb(context, result.workspace.id, { kind: "task", id: task.identifier });
  }
  const description = task.descriptionMarkdown.split("\n").map(display).join("\n");
  const comments = (result.comments ?? []).map((comment) =>
    comment.body.split("\n").map(display).join("\n"),
  );
  await context.output.result(
    result,
    [
      `${task.identifier ?? task.id}  ${display(task.title)}`,
      workspaceRoleText(result.workspace),
      status ? `Status: ${display(status.name)}` : "",
      `Priority: ${TASK_PRIORITY_LABELS[task.priority]}`,
      description ? `\n${description}\n` : "",
      ...(comments.length ? ["", "Comments", ...comments] : []),
      cacheText(result.cache),
    ]
      .filter(Boolean)
      .join("\n"),
    true,
  );
}
