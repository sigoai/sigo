import { TASK_PRIORITIES, TASK_PRIORITY_LABELS, taskPrioritySchema } from "@sigo/tasks/contract";

import type { CliContext } from "./context.ts";
import { CliFailure } from "./output.ts";
import { referenceControlCharacters } from "./reference-grammar.ts";
import {
  cacheText,
  readCatalog,
  replicaRequest,
  selectWorkspace,
  workspaceRoleText,
  workspaceSelector,
  type WorkspaceFlags,
} from "./workspace-command.ts";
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
  const result = await replicaRequest(context, {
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
    (row) => `${row.identifier ?? ""}  ${display(row.title)}  ${statuses.get(row.statusId) ?? ""}`,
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

export async function taskView(context: CliContext, flags: WorkspaceFlags, selector: string) {
  const reference = parseTaskReference(selector);
  if (!reference)
    throw new CliFailure("usage", "Use a Task number such as PAY-41.", "sigo task list");
  const catalog = await readCatalog(context);
  const matches = catalog.workspaces.filter((entry) => entry.key === reference.workspaceKey);
  if (matches.length === 0)
    throw new CliFailure("usage", "No Workspace matches that Task number.", "sigo workspace list");

  const selection =
    flags.workspace ?? (matches.length > 1 ? workspaceSelector(catalog, flags) : undefined);
  const [only] = matches;
  const workspace =
    only && matches.length === 1 && selection === undefined
      ? only
      : await selectWorkspace(context, { ...catalog, workspaces: matches }, selection);
  const result = await replicaRequest(context, {
    action: "task_view",
    id: workspace.id,
    number: reference.number,
  });
  if (result.type !== "task_view")
    throw new CliFailure("failed", "Could not read the Task.", "sigo task list");
  const { task, status } = result;
  const description = task.descriptionMarkdown.split("\n").map(display).join("\n");
  await context.output.result(
    result,
    [
      `${task.identifier}  ${display(task.title)}`,
      workspaceRoleText(result.workspace),
      status ? `Status: ${display(status.name)}` : "",
      `Priority: ${TASK_PRIORITY_LABELS[task.priority]}`,
      description ? `\n${description}\n` : "",
      cacheText(result.cache),
    ]
      .filter(Boolean)
      .join("\n"),
    true,
  );
}
