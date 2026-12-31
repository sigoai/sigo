import { CREATE_MANY_TASKS_MUTATION } from "@sigo/tasks/contract";
import type { SyncContractStep } from "@sigo/workspaces/server";

const task = {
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

/**
 * v8 adds Task relations. Clients up to v7 pass over a collection they do not know. A batch of new
 * Tasks may name labels since v8, where v7 forbade the field, so a v7 batch is valid as it is.
 */
export const TASK_RELATIONS_STEP: SyncContractStep = {
  from: 7,
  collections: {},
  mutations: {
    [CREATE_MANY_TASKS_MUTATION]: {
      toNewer: (payload) => payload,
      resultToOlder: (result) => result,
      examples: [
        {
          payload: { tasks: [{ id: "task", title: "Task" }] },
          result: { operationId: "create", tasks: [{ task }] },
        },
        {
          payload: { undoOperationId: "create" },
          result: { operationId: "create", tasks: [], deletedTaskIds: ["task"] },
        },
      ],
    },
  },
};
