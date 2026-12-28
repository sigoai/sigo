import { useStore } from "@sigo/state/react";
import { use, useEffect, useRef } from "react";

import {
  attachmentProblem,
  type CommentAttachmentField,
} from "../comments/comment-attachment-field.tsx";
import {
  joinCommentAttachments,
  splitCommentAttachments,
  type CommentAttachment,
} from "../comments/comment-attachments.ts";
import { CommentFilesContext } from "../comments/comment-files.ts";
import type { TaskCommentDraftStore, TaskCommentDraftTarget } from "./task-comment-drafts.ts";

/** The files of one field. Each one goes into the draft when it is uploaded, also when its Task was left meanwhile. */
export function useTaskCommentAttachments({
  drafts,
  target,
  taskId,
  value,
}: {
  readonly drafts: TaskCommentDraftStore;
  readonly target: TaskCommentDraftTarget;
  readonly taskId: string;
  /** What the field holds, which is not a draft yet while an edit has not changed anything. */
  readonly value: string;
}): CommentAttachmentField | undefined {
  const files = use(CommentFilesContext);
  const uploads = useStore(drafts.uploads, (all) => all);
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  }, [value]);
  if (!files) return undefined;

  function keep(attachment: CommentAttachment) {
    const now = splitCommentAttachments(drafts.getState()[target]?.text ?? latest.current);
    const markdown = joinCommentAttachments(now.text, [...now.attachments, attachment]);
    drafts.write(target, taskId, markdown);
  }

  return {
    uploads: uploads.filter((upload) => upload.target === target),
    attach(chosen) {
      if (files.isOffline)
        return "Files can only be attached while you are online. You can post the text without them.";
      const problems: string[] = [];
      for (const file of chosen) {
        const problem = attachmentProblem(file);
        if (problem) problems.push(problem);
        else drafts.uploads.start(target, file, files.upload, keep);
      }
      return problems.join(" ") || undefined;
    },
    retry: drafts.uploads.retry,
    remove: drafts.uploads.remove,
  };
}
