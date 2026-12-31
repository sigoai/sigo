import type { DiscussionThread } from "@sigo/comments/client";
import { useStore } from "@sigo/state/react";
import { useState } from "react";

import { Button } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import { CommentBody } from "../comments/comment-body.tsx";
import { readDraftTarget, type TaskCommentDraftStore } from "./task-comment-drafts.ts";

/** What was written on a Task or Document that has no field for it any more (DeskTaskDetail `deleted-comment`). */
export function UnsentTaskComments({
  drafts,
  taskId,
}: {
  readonly drafts: TaskCommentDraftStore;
  readonly taskId: string;
}) {
  const all = useStore(drafts, (state) => state);
  return Object.entries(all)
    .filter(([, draft]) => draft.taskId === taskId && draft.text.length > 0)
    .map(([target, { text }]) => <UnsentTaskComment key={target} target={target} text={text} />);
}

/**
 * What was written in a thread or an edit that somebody deleted meanwhile, on the subject page. It
 * stays until the person who wrote it lets it go.
 */
export function StrandedTaskComments({
  threads,
  drafts,
  taskId,
}: {
  readonly threads: readonly DiscussionThread[];
  readonly drafts: TaskCommentDraftStore;
  readonly taskId: string;
}) {
  const all = useStore(drafts, (state) => state);
  const hasField = (target: string) => {
    const { kind, id } = readDraftTarget(target);
    if (kind === "task" || kind === "document" || kind === "review") return true;
    if (kind === "thread") return threads.some((thread) => thread.id === id);
    return threads.some(({ comments }) =>
      comments.some((said) => said.id === id && said.body !== null),
    );
  };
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

export function UnsentTaskComment({
  target,
  text,
  problem,
  onDiscard,
}: {
  readonly target: string;
  readonly text: string;
  /** Why, where nothing else on the page says it. */
  readonly problem?: string | undefined;
  readonly onDiscard?: () => void;
}) {
  const { kind } = readDraftTarget(target);
  const title =
    kind === "comment"
      ? "Your edit was not saved"
      : kind === "review"
        ? "Your request was not sent"
        : "Your comment was not posted";
  const [copied, setCopied] = useState<string | null>(null);
  async function copy() {
    const done = await copyText(text, "Could not copy. Select the text and copy it instead.");
    if (done) setCopied(text);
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
      {problem && <p className="m-0 mb-1.5 text-danger">{problem}</p>}
      <div className="max-h-60 overflow-y-auto">
        <CommentBody markdown={text} />
      </div>
    </section>
  );
}
