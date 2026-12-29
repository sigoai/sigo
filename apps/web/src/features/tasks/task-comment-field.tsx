import type { FocusEvent } from "react";

import { CommentComposer } from "../comments/comment-composer.tsx";
import { useAfterPress } from "../comments/use-after-press.ts";
import {
  useTaskCommentDraft,
  type TaskCommentDraftStore,
  type TaskCommentDraftTarget,
} from "./task-comment-drafts.ts";
import { useTaskCommentAttachments } from "./use-task-comment-attachments.ts";

/** A field for a comment or a reply. Its text is the draft of `target` on this device. */
export function TaskCommentField({
  drafts,
  target,
  taskId,
  label,
  submitLabel,
  canPost,
  onPost,
  autoFocus,
  onLeaveEmpty,
  onCancel,
}: {
  readonly drafts: TaskCommentDraftStore;
  readonly target: TaskCommentDraftTarget;
  readonly taskId: string;
  readonly label: string;
  readonly submitLabel: "Comment" | "Reply";
  /** False while this version of Sigo cannot sync: the text stays in the field. */
  readonly canPost: boolean;
  /** Sends the text and empties the field. */
  readonly onPost: (markdown: string) => void;
  readonly autoFocus?: boolean | undefined;
  /** The focus went elsewhere and there is nothing to keep. */
  readonly onCancel?: (() => void) | undefined;
  readonly onLeaveEmpty?: (() => void) | undefined;
}) {
  const afterPress = useAfterPress();
  const draft = useTaskCommentDraft(drafts, target);
  const text = draft?.text ?? "";
  const attachments = useTaskCommentAttachments({ drafts, target, taskId, value: text });

  function onBlur({ currentTarget, relatedTarget }: FocusEvent<HTMLDivElement>) {
    // The field keeps the focus of the page while another window has the keyboard.
    if (text || attachments?.uploads.length || currentTarget.contains(relatedTarget)) return;
    if (currentTarget.contains(document.activeElement)) return;
    if (onLeaveEmpty) afterPress(onLeaveEmpty);
  }

  return (
    <div onBlur={onBlur}>
      <CommentComposer
        label={label}
        submitLabel={submitLabel}
        value={text}
        onValueChange={(markdown) => drafts.write(target, taskId, markdown)}
        onSubmit={(markdown) => {
          if (canPost) onPost(markdown);
        }}
        problem={
          text && !canPost
            ? "Update Sigo to post this. Your text is still here."
            : draft?.returned?.problem
        }
        attachments={attachments}
        autoFocus={autoFocus}
        onCancel={onCancel}
      />
    </div>
  );
}
