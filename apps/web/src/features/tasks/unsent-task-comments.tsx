import { useStore } from "@sigo/state/react";
import {
  taskCommentThreadsCollectionDescriptor,
  taskCommentsCollectionDescriptor,
} from "@sigo/tasks/client";
import { useState } from "react";

import { Button } from "../../ui/index.ts";
import { CommentBody } from "../comments/comment-body.tsx";
import type { TaskCommentDraftStore } from "./task-comment-drafts.ts";
import type { WorkspaceTasksContextValue } from "./workspace-tasks-sync-helpers.ts";

type Session = WorkspaceTasksContextValue["session"];

/** The Task of a draft that came back before this device knew its thread. */
function taskOf(session: Session, target: string): string | undefined {
  const [kind, id = ""] = target.split(":", 2);
  const threads = session.getCollection(taskCommentThreadsCollectionDescriptor);
  if (kind === "thread") return threads.get(id)?.taskId;
  const comment = session.getCollection(taskCommentsCollectionDescriptor).get(id);
  return comment && threads.get(comment.threadId)?.taskId;
}

/** What was written on a Task that has no field for it any more (DeskTaskDetail `deleted-comment`). */
export function UnsentTaskComments({
  session,
  drafts,
  taskId,
}: {
  readonly session: Session;
  readonly drafts: TaskCommentDraftStore;
  readonly taskId: string;
}) {
  const all = useStore(drafts, (state) => state);
  return Object.entries(all)
    .filter(([target, draft]) => (draft.taskId ?? taskOf(session, target)) === taskId)
    .map(([target, { text }]) => <UnsentTaskComment key={target} text={text} />);
}

function UnsentTaskComment({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
    } catch {
      // The browser refused clipboard access. The text can still be selected.
    }
  }
  return (
    <section
      aria-label="Your comment was not posted"
      className="w-full max-w-110 rounded-card bg-fill-faint px-3.5 py-3 text-left text-body leading-5"
    >
      <div className="mb-1 flex items-center">
        <h2 className="m-0 flex-1 text-body leading-5 font-medium text-fg">
          Your comment was not posted
        </h2>
        <Button
          variant="ghost"
          className="-mr-2 h-7 px-2.25 text-body font-normal text-fg-muted"
          onClick={() => void copy()}
        >
          <span aria-live="polite">{copied === text ? "Copied" : "Copy text"}</span>
        </Button>
      </div>
      <div className="max-h-60 overflow-y-auto">
        <CommentBody markdown={text} />
      </div>
    </section>
  );
}
