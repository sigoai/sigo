import { taskRowSchema, taskContextSchema } from "@sigo/tasks/contract";
import {
  PROJECTS_COLLECTION,
  PROJECT_EVENTS_COLLECTION,
  projectMutationResultSchema,
  projectEventSchema,
  workspaceProjectSchema,
} from "@sigo/workspaces/contract";
import { WorkspaceStoreError, type SyncContractStep } from "@sigo/workspaces/server";
import { z } from "zod";

import { taskExample } from "./workspace-sync-step-v7.ts";

const event = {
  id: "660a1cdc-c11b-4c1f-98ac-ba8c680e45fa",
  projectId: "660a1cdc-c11b-4c1f-98ac-ba8c680e45f9",
  actorAccountId: "ada",
  actorName: "Ada",
  createdAt: 1,
  fromValue: null,
};

const task = { ...taskExample, projectId: event.projectId, outcomeId: event.id };
const operationId = "move";
const moved = { operationId, tasks: [task] };
const report = {
  summary: "Sent",
  findings: [],
  checks: [],
  files: [],
  pullRequest: null,
  source: { kind: "no_repository" },
};
const delivery = {
  ...report,
  id: "work",
  taskId: task.id,
  revision: 1,
  environmentName: "Mac",
  agentName: "Codex",
  deliveredBy: "ada",
  deliveredByName: "Ada",
  deliveredAt: 1,
  decision: null,
};

function olderTask(raw: unknown) {
  const { outcomeId: _outcomeId, ...older } = taskRowSchema.parse(raw);
  return older;
}

const oneTask = z.looseObject({ task: taskRowSchema });
const manyTasks = z.looseObject({ tasks: z.array(z.union([taskRowSchema, oneTask])) });

function olderBatchItem(item: z.infer<typeof taskRowSchema> | z.infer<typeof oneTask>) {
  return "task" in item ? { ...item, task: olderTask(item.task) } : olderTask(item);
}

function olderResult(raw: unknown): unknown {
  const single = oneTask.safeParse(raw);
  if (single.success) return { ...single.data, task: olderTask(single.data.task) };
  const batch = manyTasks.safeParse(raw);
  if (!batch.success) return raw;
  return {
    ...batch.data,
    tasks: batch.data.tasks.map(olderBatchItem),
  };
}

function mutation(payload: unknown, result: unknown) {
  return {
    toNewer: (input: unknown) => input,
    resultToOlder: olderResult,
    examples: [{ payload, result }] as const,
  };
}

const { project } = projectMutationResultSchema.parse({
  project: {
    id: event.projectId,
    shortId: "660a1cdcc11b",
    name: "Payments",
    summary: "",
    icon: null,
    color: "tile-1",
    status: "planned",
    leadAccountId: "ada",
    targetDate: null,
    repositories: [],
    createdBy: "ada",
    createdAt: 1,
    updatedAt: 1,
    startedAt: null,
    closedAt: null,
    deletedAt: null,
    deletedBy: null,
    deletedByName: null,
  },
});
function olderProject(raw: unknown) {
  return { ...workspaceProjectSchema.parse(raw), briefMarkdown: "" };
}

function olderContext(raw: unknown) {
  const context = taskContextSchema.parse(raw);
  return {
    ...context,
    task: olderTask(context.task),
    project: context.project && { ...context.project, briefMarkdown: "" },
  };
}

function projectMutation(payload: {
  id: string;
  name?: string;
  status?: "backlog";
  briefMarkdown?: "";
}) {
  return {
    toNewer: (input: unknown) => {
      const parsed = z.looseObject({ briefMarkdown: z.string().optional() }).safeParse(input);
      if (!parsed.success) return input;
      const { briefMarkdown, ...fields } = parsed.data;
      if (briefMarkdown) {
        throw new WorkspaceStoreError(
          "INVALID_MUTATION",
          "Update Sigo and save the Project brief as a Document.",
        );
      }
      return fields.status === "backlog" ? { ...fields, status: "planned" } : fields;
    },
    resultToOlder: (result: unknown) => ({
      project: olderProject(projectMutationResultSchema.parse(result).project),
    }),
    examples: [{ payload, result: { project } }] as const,
  };
}

/** v8 ignores the new collection. Its Project Activity only understands the earlier event kinds. */
export const PROJECT_OUTCOMES_STEP: SyncContractStep = {
  from: 8,
  collections: {
    tasks: { toOlder: olderTask, examples: [task] },
    // Every current Project status is also valid in v8.
    [PROJECTS_COLLECTION]: { toOlder: olderProject, examples: [project] },
    [PROJECT_EVENTS_COLLECTION]: {
      toOlder: (raw) => {
        const row = projectEventSchema.parse(raw);
        if (
          row.kind === "goal" ||
          row.kind.startsWith("outcome_") ||
          row.kind.startsWith("evidence_") ||
          row.kind.startsWith("decision_")
        )
          return null;
        const { ordinal: _ordinal, details, ...older } = row;
        if (details?.kind === "lead" && details.reason) {
          return { ...older, fromValue: details.fromName ?? row.fromValue };
        }
        return older;
      },
      examples: [
        { ...event, kind: "name", toValue: "Payments", ordinal: 2 },
        {
          ...event,
          kind: "lead",
          toValue: "ada",
          details: { kind: "lead", fromName: null, toName: "Ada" },
        },
        { ...event, kind: "goal", toValue: "No duplicate charges" },
        { ...event, kind: "outcome_added", toValue: "Receipt" },
        { ...event, kind: "evidence_added", toValue: "Receipt" },
        { ...event, kind: "evidence_removed", fromValue: "Receipt", toValue: null },
        { ...event, kind: "decision_added", toValue: "Pay daily" },
      ],
    },
  },
  queries: {
    "tasks.getContext": {
      resultToOlder: olderContext,
      examples: [
        {
          task,
          status: null,
          commentThreads: [],
          project: { id: event.projectId, defaultRepository: null },
          contentTrust: "untrusted",
          unread: null,
        },
      ],
    },
  },
  mutations: {
    "projects.create": projectMutation({
      id: event.projectId,
      name: "Payments",
      briefMarkdown: "",
      status: "backlog",
    }),
    "projects.update": projectMutation({ id: event.projectId, status: "backlog" }),
    "projects.delete": projectMutation({ id: event.projectId }),
    "projects.restore": projectMutation({ id: event.projectId }),
    "tasks.create": mutation({ id: task.id, title: task.title }, { task }),
    "tasks.createMany": mutation(
      { tasks: [{ id: task.id, title: task.title }] },
      { operationId, tasks: [{ task }] },
    ),
    "tasks.update": mutation({ id: task.id, title: task.title }, { task }),
    "tasks.restore": mutation({ id: task.id }, { task }),
    "tasks.startWork": mutation(
      { taskId: task.id, environmentId: "mac", agentName: "Codex", startedAt: 1 },
      { task },
    ),
    "tasks.endWork": mutation(
      { taskId: task.id, environmentId: "mac", workId: "work", outcome: "completed" },
      { task },
    ),
    "tasks.deliver": mutation(
      { taskId: task.id, environmentId: "mac", workId: "work", ...report },
      { task, delivery },
    ),
    "tasks.decideDelivery": mutation(
      { taskId: task.id, revision: 1, decision: "accepted" },
      { task, delivery },
    ),
    "tasks.move": mutation({ ids: [task.id], parentTaskId: null }, moved),
    "tasks.manualOrder": mutation({ positions: [{ id: task.id, manualOrderKey: "a1" }] }, moved),
    "tasks.boardMove": mutation({ positions: [{ id: task.id, priority: "high" }] }, moved),
    "tasks.changeRelations": mutation(
      { undoOperationId: operationId },
      { ...moved, added: [], removed: [] },
    ),
    "tasks.updateMany": mutation(
      { ids: [task.id], patch: { priority: "high" } },
      { tasks: [task] },
    ),
    "tasks.undoDisposition": mutation({ parent: { id: task.id, operationId } }, { tasks: [task] }),
    "tasks.undoBulk": mutation({ operationId }, { tasks: [task] }),
    "tasks.undoLabels": mutation({ operationId }, { tasks: [task] }),
  },
};
