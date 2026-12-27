import { useShallow, useStore } from "@sigo/state/react";
import { editTaskCommentOptimistically } from "@sigo/tasks/client";
import type { TaskComment } from "@sigo/tasks/contract";
import { useState } from "react";

import { EDIT_NOT_SAVED_PROBLEM, isCommentLost } from "./refused-task-comments.ts";
import { useWorkspaceTasksSession } from "./workspace-tasks-sync-context.tsx";

const DRAFT_OF_COMMENT = "comment:";

/** The edits that are open on the page of a Task. */
export interface TaskCommentEditing {
  /** `asked` was opened from the menu just now; `kept` has a draft from before. */
  stateOf(id: string): "asked" | "kept" | undefined;
  open(id: string): void;
  /** Closes the edit and forgets its draft. */
  close(id: string): void;
  save(comment: TaskComment, markdown: string): void;
}

/** An edit is open from the menu until it is saved or canceled, and again wherever its draft is. */
export function useTaskCommentEditing(taskId: string): TaskCommentEditing {
  const { session, commentDrafts: drafts } = useWorkspaceTasksSession();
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
      const { mutationId, confirmed } = editTaskCommentOptimistically(session, {
        id,
        body: markdown,
      });
      void confirmed.catch((error: unknown) => {
        // `useRefusedTaskComments` handles a refusal. Here the device could not even keep the edit.
        if (!isCommentLost(error)) return;
        drafts.giveBack({
          mutationId,
          target: `${DRAFT_OF_COMMENT}${id}`,
          taskId,
          text: markdown,
          problem: EDIT_NOT_SAVED_PROBLEM,
        });
      });
    },
  };
}
