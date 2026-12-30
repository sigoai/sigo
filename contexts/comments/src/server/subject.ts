import type { WorkspaceMutationContext } from "@sigo/workspaces/server";

import type { DocumentCommentAnchor, CommentSubject } from "../contract.ts";

export interface DocumentComments {
  describe(
    tx: import("@sigo/sqlite-store").SqliteExecutor,
    id: string,
  ): { kind: "document"; id: string; title: string } | null;
  anchor(
    tx: import("@sigo/sqlite-store").SqliteExecutor,
    documentId: string,
    threadId: string,
  ): DocumentCommentAnchor | null;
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
  taskExists(ctx: WorkspaceMutationContext, id: string): boolean;
  announceTask(ctx: WorkspaceMutationContext, id: string): void;
}

export interface CommentContext extends WorkspaceMutationContext {
  readonly subjects: CommentSubjects;
  readonly via: string | null;
}
