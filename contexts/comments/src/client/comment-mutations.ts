import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import type { DocumentCommentAnchor, CommentSubject } from "../contract/comments.ts";
import {
  DOCUMENT_COMMENT_ANCHORS_COLLECTION,
  POST_COMMENT_MUTATION,
  COMMENTS_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  postCommentResultSchema,
  type PostCommentInput,
  type CommentRow,
  type CommentThread,
} from "../contract/comments.ts";
import { createDiscussion } from "./discussion.ts";

export type PostCommentOptimisticallyInput = (
  | {
      subject: Extract<CommentSubject, { kind: "task" }>;
      threadId?: string | undefined;
      anchor?: never;
    }
  | {
      subject: Extract<CommentSubject, { kind: "document" }>;
      threadId?: undefined;
      anchor: DocumentCommentAnchor;
    }
  | { subject: CommentSubject; threadId: string; anchor?: never }
) & {
  /** Markdown, trimmed and within `MAX_COMMENT_LENGTH`. */
  readonly body: string;
  readonly authorId: string;
  /** Null when it is not known on this device yet. The Service writes the real one. */
  readonly authorName: string | null;
  /** Names the comment and its change. The same name again, after a restart, does not post twice. */
  readonly id?: string | undefined;
  /** Another start of the app may have queued it already. */
  readonly resume?: boolean | undefined;
  readonly onQueued?: (() => void) | undefined;
};

/** Shows a comment at once and sends it when the Service can be reached. */
export function postCommentOptimistically(
  session: WorkspaceSyncSession,
  input: PostCommentOptimisticallyInput,
): { readonly id: string; readonly confirmed: Promise<CommentRow> } {
  const { subject, body, authorId, authorName, resume, onQueued } = input;
  const now = Date.now();
  const id = input.id ?? uuidv7(now);
  const threadId = input.threadId ?? id;
  // The last word stands last, also when the clock of this device runs behind the Service's. A comment
  // of a subject that is not open waits for the Service to know its place.
  const latest = createDiscussion(session, subject.id, subject.kind)
    .getState()
    .threads.filter((thread) => input.threadId === undefined || thread.id === threadId)
    .flatMap(({ comments }) => comments.map(({ createdAt }) => createdAt + 1));
  const comment: CommentRow = {
    id,
    subject,
    threadId,
    body,
    authorId,
    authorName,
    via: null,
    createdAt: Math.max(now, ...latest),
    editedAt: null,
    deletedAt: null,
  };
  const thread: CommentThread = { id, subject, resolution: null };
  const payload: PostCommentInput =
    input.threadId !== undefined
      ? { id, threadId, body }
      : input.anchor
        ? { id, subject: input.subject, body, anchor: input.anchor }
        : { id, subject: input.subject, body };

  const confirmed = session
    .mutate({
      mutationId: id,
      resume,
      onQueued,
      type: POST_COMMENT_MUTATION,
      payload,
      optimistic: [
        ...(input.anchor
          ? [
              {
                collection: DOCUMENT_COMMENT_ANCHORS_COLLECTION,
                op: "upsert" as const,
                item: { id, documentId: subject.id, anchor: input.anchor },
              },
            ]
          : []),
        ...(input.threadId === undefined
          ? [{ collection: COMMENT_THREADS_COLLECTION, op: "upsert" as const, item: thread }]
          : [
              // A reply opens a resolved thread, also one that somebody resolves before it is sent.
              {
                collection: COMMENT_THREADS_COLLECTION,
                op: "patch" as const,
                id: threadId,
                patch: { resolution: null },
              },
            ]),
        { collection: COMMENTS_COLLECTION, op: "upsert", item: comment },
      ],
    })
    .then((ack) => postCommentResultSchema.parse(ack.result).comment);
  return { id, confirmed };
}
