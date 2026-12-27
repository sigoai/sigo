import { useShallow, useStore } from "@sigo/state/react";
import { editTaskCommentOptimistically } from "@sigo/tasks/client";
import type { TaskComment } from "@sigo/tasks/contract";
import { useState } from "react";

import { taskCommentDrafts, type TaskCommentDraftStore } from "./task-comment-drafts.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

const DRAFT_OF_COMMENT = "comment:";

/** The edits that are open on the page of a Task. */
export interface TaskCommentEditing {
  readonly drafts: TaskCommentDraftStore;
  /** `asked` was opened from the menu just now; `kept` has a draft from before. */
  stateOf(id: string): "asked" | "kept" | undefined;
  open(id: string): void;
  /** Closes the edit and forgets its draft. */
  close(id: string): void;
  save(comment: TaskComment, markdown: string): void;
}

/** An edit is open from the menu until it is saved or canceled, and again wherever its draft is. */
export function useTaskCommentEditing(taskId: string): TaskCommentEditing {
  const { session, workspace, serviceOrigin, currentAccountId } = useWorkspaceTasksSession();
  const drafts = taskCommentDrafts({
    serviceOrigin,
    workspaceId: workspace.id,
    accountId: currentAccountId ?? "",
  });
  const kept = useStore(
    drafts,
    useShallow((all) =>
      Object.entries(all).flatMap(([target, draft]) =>
        target.startsWith(DRAFT_OF_COMMENT) && draft.taskId === taskId
          ? [target.slice(DRAFT_OF_COMMENT.length)]
          : [],
      ),
    ),
  );
  const [asked, setAsked] = useState<ReadonlySet<string>>(() => new Set());

  return {
    drafts,
    stateOf(id) {
      if (asked.has(id)) return "asked";
      return kept.includes(id) ? "kept" : undefined;
    },
    open: (id) => setAsked((before) => new Set([...before, id])),
    close(id) {
      setAsked((before) => new Set([...before].filter((other) => other !== id)));
      drafts.write(`${DRAFT_OF_COMMENT}${id}`, taskId, "");
    },
    save({ id, body }, markdown) {
      if (markdown === body) return;
      // A refusal is reported through `onMutationRejected`.
      void editTaskCommentOptimistically(session, { id, body: markdown }).confirmed.catch(
        () => undefined,
      );
    },
  };
}
