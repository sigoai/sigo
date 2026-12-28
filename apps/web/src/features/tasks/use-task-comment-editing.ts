import { useShallow, useStore } from "@sigo/state/react";
import type { TaskComment } from "@sigo/tasks/contract";
import { useState } from "react";

import { sendTaskComment } from "./send-task-comment.ts";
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
  const { session, commentDrafts: drafts, currentAccountId } = useWorkspaceTasksSession();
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
      drafts.uploads.stop(`${DRAFT_OF_COMMENT}${id}`);
      drafts.write(`${DRAFT_OF_COMMENT}${id}`, taskId, "");
    },
    save({ id, body }, markdown) {
      if (markdown === body) return;
      if (currentAccountId === null) return;
      const edit = drafts.send(`${DRAFT_OF_COMMENT}${id}`, taskId, markdown);
      sendTaskComment(session, drafts, { id: currentAccountId, name: null }, edit);
    },
  };
}
