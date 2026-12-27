import { useState, type FocusEvent } from "react";

import { CommentComposer } from "../comments/comment-composer.tsx";

/** A field for a comment or a reply, with the text that is being written in it. */
export function TaskCommentField({
  label,
  submitLabel,
  canPost,
  onPost,
  autoFocus,
  onLeaveEmpty,
}: {
  readonly label: string;
  readonly submitLabel: "Comment" | "Reply";
  /** False while this version of Sigo cannot sync: the text stays in the field. */
  readonly canPost: boolean;
  readonly onPost: (markdown: string) => void;
  readonly autoFocus?: boolean | undefined;
  /** The focus went elsewhere and there is nothing to keep. */
  readonly onLeaveEmpty?: (() => void) | undefined;
}) {
  const [draft, setDraft] = useState("");

  function onBlur({ currentTarget, relatedTarget }: FocusEvent<HTMLDivElement>) {
    // The field keeps the focus of the page while another window has the keyboard.
    if (draft || currentTarget.contains(relatedTarget)) return;
    if (currentTarget.contains(document.activeElement)) return;
    onLeaveEmpty?.();
  }

  return (
    <div onBlur={onBlur}>
      <CommentComposer
        label={label}
        submitLabel={submitLabel}
        value={draft}
        onValueChange={setDraft}
        onSubmit={(markdown) => {
          if (!canPost) return;
          onPost(markdown);
          setDraft("");
        }}
        problem={
          draft && !canPost ? "Update Sigo to post this. Your text is still here." : undefined
        }
        autoFocus={autoFocus}
      />
    </div>
  );
}
