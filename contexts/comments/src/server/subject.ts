import type { WorkspaceMutationContext } from "@sigo/workspaces/server";

import type { CommentSubject } from "../contract.ts";

export interface CommentSubjects {
  requireLive(
    ctx: WorkspaceMutationContext,
    subject: CommentSubject,
  ): { title: string; identifier: string };
  started(ctx: WorkspaceMutationContext, subject: CommentSubject, threadId: string): void;
  taskExists(ctx: WorkspaceMutationContext, id: string): boolean;
  announceTask(ctx: WorkspaceMutationContext, id: string): void;
}

export interface CommentContext extends WorkspaceMutationContext {
  readonly subjects: CommentSubjects;
  readonly via: string | null;
}
