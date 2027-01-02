import { COMMENT_UPDATES_COLLECTION, subjectUpdateSchema } from "@sigo/comments/contract";
import { CREATE_MANY_TASKS_MUTATION } from "@sigo/tasks/contract";
import type { SyncContractStep } from "@sigo/workspaces/server";

export const taskExample = {
  id: "task",
  number: 1,
  identifier: "PAY-1",
  title: "Task",
  statusId: "status_planned",
  priority: "none",
  assignee: null,
  dueDate: null,
  descriptionMarkdown: "",
  descriptionSource: "client",
  projectId: null,
  parentTaskId: null,
  subTaskOrderKey: null,
  manualOrderKey: "a0",
  labelIds: [],
  createdBy: "ada",
  createdAt: 1,
  updatedAt: 1,
  deletedAt: null,
  deletedBy: null,
};

const update = {
  id: "task:task",
  subject: { kind: "task", id: "task" },
  at: 1,
  firstCommentId: null,
  through: 1,
};
const actor = { actorId: "ada", actorName: "Ada", via: "Codex" };

/**
 * v8 adds Task relations and Delivery revisions. Clients up to v7 pass over a collection they do not know.
 * They cannot decide about a result, and reading does not settle a review, so they do not see that one waits. One row holds all
 * that is new on a Task, so until somebody decides they do not see its other news either, except a mention. A batch of new
 * Tasks may name labels since v8, where v7 forbade the field, so a v7 batch is valid as it is.
 */
export const TASK_WORKFLOW_STEP: SyncContractStep = {
  from: 7,
  collections: {
    [COMMENT_UPDATES_COLLECTION]: {
      toOlder: (raw) => {
        const row = subjectUpdateSchema.parse(raw);
        return row.waiting?.reason === "review" || row.news.kind === "review" ? null : row;
      },
      examples: [
        { ...update, waiting: null, news: { kind: "status", ...actor } },
        { ...update, waiting: { reason: "review", since: 1 }, news: { kind: "review", ...actor } },
      ],
    },
  },
  mutations: {
    [CREATE_MANY_TASKS_MUTATION]: {
      toNewer: (payload) => payload,
      resultToOlder: (result) => result,
      examples: [
        {
          payload: { tasks: [{ id: "task", title: "Task" }] },
          result: { operationId: "create", tasks: [{ task: taskExample }] },
        },
        {
          payload: { undoOperationId: "create" },
          result: { operationId: "create", tasks: [], deletedTaskIds: ["task"] },
        },
      ],
    },
  },
};
