import {
  createTaskViewOptimistically,
  deleteTaskViewOptimistically,
  restoreTaskViewOptimistically,
  taskViewNeighborSortKey,
  updateTaskViewOptimistically,
} from "@sigo/tasks/client";
import { ALL_TASKS_VIEW, type TaskViewRow, type TaskViewVisibility } from "@sigo/tasks/contract";

import { pageHrefOr } from "../account/page-location.ts";
import { buildTaskViewShareUrl, copyTextToClipboard } from "./task-detail-helpers.ts";
import type { OpenTaskView } from "./use-task-view.ts";
import type { WorkspaceTasksContextValue } from "./workspace-tasks-sync-context.tsx";

export interface TaskViewDraft {
  readonly name: string;
  readonly visibility: TaskViewVisibility;
}

/** A refused change is reported by the sync session, so nothing here waits for the answer. */
function settle(confirmed: Promise<unknown>): void {
  void confirmed.catch(() => undefined);
}

/** Saves, renames, moves and deletes Views. */
export function taskViewActions(ctx: WorkspaceTasksContextValue, view: OpenTaskView) {
  const { session, currentAccountId, recordWorkspaceUndo } = ctx;

  return {
    create: (draft: TaskViewDraft): void => {
      if (currentAccountId === null) return;
      const created = createTaskViewOptimistically(
        session,
        { ...draft, definition: view.definition },
        currentAccountId,
      );
      settle(created.confirmed);
      // The changes live in the new View now; the one they were made on is as it was.
      view.reset();
      void view.select(created.view.id);
    },
    save: (row: TaskViewRow): void => {
      const { mutationId, confirmed } = updateTaskViewOptimistically(session, row, {
        definition: view.definition,
      });
      settle(confirmed);
      view.reset();
      recordWorkspaceUndo(mutationId, `${row.name} saved`, () =>
        settle(
          updateTaskViewOptimistically(session, row, { definition: row.definition }).confirmed,
        ),
      );
    },
    edit: (row: TaskViewRow, draft: TaskViewDraft): void => {
      if (draft.name === row.name && draft.visibility === row.visibility) return;
      settle(
        updateTaskViewOptimistically(session, row, {
          ...(draft.name !== row.name && { name: draft.name }),
          ...(draft.visibility !== row.visibility && { visibility: draft.visibility }),
        }).confirmed,
      );
    },
    move: (row: TaskViewRow, direction: "left" | "right"): void => {
      const rows = view.tabs.flatMap(({ saved }) => (saved ? [saved] : []));
      const sortKey = taskViewNeighborSortKey(rows, row, direction);
      if (sortKey) settle(updateTaskViewOptimistically(session, row, { sortKey }).confirmed);
    },
    remove: async (row: TaskViewRow): Promise<void> => {
      const wasOpen = view.open.id === row.id;
      // Leave it first: a list whose View vanishes says that someone else deleted it.
      if (wasOpen) await view.select(ALL_TASKS_VIEW.id);
      const { mutationId, confirmed } = deleteTaskViewOptimistically(session, row.id);
      settle(confirmed);
      recordWorkspaceUndo(mutationId, `${row.name} deleted`, () => {
        settle(restoreTaskViewOptimistically(session, row).confirmed);
        if (wasOpen) void view.select(row.id);
      });
    },
    copyLink: async (row: TaskViewRow): Promise<void> => {
      const url = buildTaskViewShareUrl(
        pageHrefOr("https://sigo.sh/"),
        ctx.workspace.address,
        row.id,
        {
          serviceOrigin: ctx.serviceOrigin,
        },
      );
      // The browser may refuse the clipboard, for example without focus.
      const copied = await copyTextToClipboard(url).catch(() => false);
      ctx.showInfoToast(copied ? "Link copied" : "Could not copy the link");
    },
  };
}

export type TaskViewActions = ReturnType<typeof taskViewActions>;
