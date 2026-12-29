import type { WorkspaceMutationContext } from "@sigo/workspaces/server";

import type { DocumentCommentAnchor, CommentSubject, CommentRow } from "../contract.ts";

export interface DocumentComments {
  requireLive(ctx: WorkspaceMutationContext, id: string): { title: string; identifier: string };
  started(
    ctx: WorkspaceMutationContext,
    documentId: string,
    threadId: string,
    anchor: DocumentCommentAnchor,
  ): void;
}
export interface CommentSubjects {
  requireLive(
    ctx: WorkspaceMutationContext,
    subject: CommentSubject,
  ): { title: string; identifier: string };
  started(
    ctx: WorkspaceMutationContext,
    subject: CommentSubject,
    threadId: string,
    anchor?: DocumentCommentAnchor,
  ): void;
  watchUpdates(ctx: WorkspaceMutationContext, subject: CommentSubject): () => void;
  follow(ctx: WorkspaceMutationContext, subject: CommentSubject, accountId: string): void;
  posted(ctx: WorkspaceMutationContext, comment: CommentRow, named: readonly string[]): void;
  edited(ctx: WorkspaceMutationContext, comment: CommentRow, named: readonly string[]): void;
  readonly updatesCollection: string;
  taskExists(ctx: WorkspaceMutationContext, id: string): boolean;
  announceTask(ctx: WorkspaceMutationContext, id: string): void;
}

export interface CommentContext extends WorkspaceMutationContext {
  readonly subjects: CommentSubjects;
  readonly via: string | null;
}
