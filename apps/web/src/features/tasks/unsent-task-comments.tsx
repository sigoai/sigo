import { useStore } from "@sigo/state/react";
import type { TaskDiscussionThread } from "@sigo/tasks/client";
import { useState } from "react";

import { Button } from "../../ui/index.ts";
import { CommentBody } from "../comments/comment-body.tsx";
import type { TaskCommentDraftStore } from "./task-comment-drafts.ts";
import { taskOfCommentTarget } from "./task-comment-place.ts";
import type { WorkspaceTasksContextValue } from "./workspace-tasks-sync-helpers.ts";

type Session = WorkspaceTasksContextValue["session"];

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
    .filter(([target, draft]) => (draft.taskId ?? taskOfCommentTarget(session, target)) === taskId)
    .map(([target, { text }]) => <UnsentTaskComment key={target} target={target} text={text} />);
}

/**
 * What was written in a thread or an edit that somebody deleted meanwhile, on the page of its Task. It
 * stays until the person who wrote it lets it go.
 */
export function StrandedTaskComments({
  threads,
  drafts,
  taskId,
}: {
  readonly threads: readonly TaskDiscussionThread[];
  readonly drafts: TaskCommentDraftStore;
  readonly taskId: string;
}) {
  const all = useStore(drafts, (state) => state);
  const hasField = (target: string) =>
    target.startsWith("task:") ||
    threads.some(
      ({ id, comments }) =>
        target === `thread:${id}` ||
        comments.some((said) => said.body !== null && target === `comment:${said.id}`),
    );
  const stranded = Object.entries(all).filter(
    ([target, draft]) => draft.taskId === taskId && !hasField(target),
  );
  if (stranded.length === 0) return null;
  return (
    <div className="mt-3 flex flex-col gap-3">
      {stranded.map(([target, { text }]) => (
        <UnsentTaskComment
          key={target}
          target={target}
          text={text}
          onDiscard={() => drafts.discard(target)}
        />
      ))}
    </div>
  );
}

function UnsentTaskComment({
  target,
  text,
  onDiscard,
}: {
  readonly target: string;
  readonly text: string;
  readonly onDiscard?: () => void;
}) {
  const title = target.startsWith("comment:")
    ? "Your edit was not saved"
    : "Your comment was not posted";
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
      aria-label={title}
      className="w-full max-w-110 rounded-card bg-fill-faint px-3.5 py-3 text-left text-body leading-5"
    >
      <div className="mb-1 flex items-center">
        <h2 className="m-0 flex-1 text-body leading-5 font-medium text-fg">{title}</h2>
        <Button
          variant="ghost"
          className="-mr-2 h-7 px-2.25 text-body font-normal text-fg-muted"
          onClick={() => void copy()}
        >
          <span aria-live="polite">{copied === text ? "Copied" : "Copy text"}</span>
        </Button>
        {onDiscard && (
          <Button
            variant="ghost"
            className="-mr-2 ml-2 h-7 px-2.25 text-body font-normal text-fg-muted"
            onClick={onDiscard}
          >
            Discard
          </Button>
        )}
      </div>
      <div className="max-h-60 overflow-y-auto">
        <CommentBody markdown={text} />
      </div>
    </section>
  );
}
