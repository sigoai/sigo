import type { CommentRow } from "@sigo/comments/contract";
import { useState, type FocusEvent } from "react";

import { CommentComposer } from "../comments/comment-composer.tsx";
import { useAfterPress } from "../comments/use-after-press.ts";
import { useTaskCommentDraft, type TaskCommentDraftStore } from "./task-comment-drafts.ts";
import { useTaskCommentAttachments } from "./use-task-comment-attachments.ts";

/** The text of one's own comment while it is being edited, kept as a draft of its own. */
export function TaskCommentEditField({
  comment,
  taskId,
  drafts,
  canSave,
  autoFocus,
  onSave,
  onClose,
}: {
  readonly comment: CommentRow;
  readonly taskId: string;
  readonly drafts: TaskCommentDraftStore;
  /** False while this version of Sigo cannot sync: the text stays in the field. */
  readonly canSave: boolean;
  readonly autoFocus: boolean;
  readonly onSave: (markdown: string) => void;
  /** Nothing is being edited any more. `done` when the person said so, and not just looked away. */
  readonly onClose: (done: boolean) => void;
}) {
  const afterPress = useAfterPress();
  const body = comment.body ?? "";
  const draft = useTaskCommentDraft(drafts, `comment:${comment.id}`);
  // Nothing is not a draft, but it is not the old text either.
  const [emptied, setEmptied] = useState(false);
  const value = draft?.text ?? (emptied ? "" : body);
  const attachments = useTaskCommentAttachments({
    drafts,
    target: `comment:${comment.id}`,
    taskId,
    value,
  });
  const changed = draft !== undefined || emptied || Boolean(attachments?.uploads.length);

  function keep(text: string) {
    setEmptied(text === "");
    drafts.write(`comment:${comment.id}`, taskId, text === body ? "" : text);
  }

  function onBlur({ currentTarget, relatedTarget }: FocusEvent<HTMLDivElement>) {
    // The field keeps the focus of the page while another window has the keyboard.
    if (changed || currentTarget.contains(relatedTarget)) return;
    if (currentTarget.contains(document.activeElement)) return;
    afterPress(() => onClose(false));
  }

  return (
    <div className="mt-1.5" onBlur={onBlur}>
      <CommentComposer
        label="Edit comment"
        submitLabel="Save"
        value={value}
        onValueChange={keep}
        onSubmit={(markdown) => {
          if (!canSave) return;
          onSave(markdown);
          onClose(true);
        }}
        onCancel={() => onClose(true)}
        problem={
          changed && !canSave
            ? "Update Sigo to save this. Your text is still here."
            : draft?.returned?.problem
        }
        attachments={attachments}
        autoFocus={autoFocus}
      />
    </div>
  );
}
