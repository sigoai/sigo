import { z } from "zod";

import { selectionAnchorSchema, type SelectionAnchor } from "./selection-contract.ts";
import { sharedExplainersPath } from "./share-contract.ts";

export const MAX_EXPLAINER_COMMENT_LENGTH = 4000;
const commentText = z.string().trim().min(1).max(MAX_EXPLAINER_COMMENT_LENGTH);

export type ExplainerCommentAnswerAttribution = "claude-code" | "codex" | "agent";

export const explainerCommentAnswerAttributionSchema: z.ZodType<
  ExplainerCommentAnswerAttribution,
  ExplainerCommentAnswerAttribution
> = z.enum(["claude-code", "codex", "agent"]);

export type ExplainerCommentCommand =
  | { kind: "create"; id: string; version: number; anchor: SelectionAnchor; text: string }
  | {
      kind: "reply";
      id: string;
      threadId: string;
      text: string;
      answeredBy?: ExplainerCommentAnswerAttribution | undefined;
    }
  | { kind: "resolve"; threadId: string };

export const explainerCommentCommandSchema: z.ZodType<ExplainerCommentCommand> =
  z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("create"),
      id: z.uuid(),
      version: z.number().int().positive(),
      anchor: selectionAnchorSchema,
      text: commentText,
    }),
    z.strictObject({
      kind: z.literal("reply"),
      id: z.uuid(),
      threadId: z.uuid(),
      text: commentText,
      answeredBy: explainerCommentAnswerAttributionSchema.optional(),
    }),
    z.strictObject({ kind: z.literal("resolve"), threadId: z.uuid() }),
  ]);

interface ExplainerCommentMessage {
  id: string;
  authorName: string;
  text: string;
  createdAt: number;
  answeredBy?: ExplainerCommentAnswerAttribution | undefined;
  isOwn?: boolean | undefined;
}

export interface ExplainerCommentThread {
  id: string;
  version: number;
  anchor: SelectionAnchor;
  resolvedAt: number | null;
  addressedInVersion: number | null;
  messages: ExplainerCommentMessage[];
  canResolve: boolean;
}

export const explainerCommentMessageSchema: z.ZodType<ExplainerCommentMessage> = z.object({
  id: z.uuid(),
  authorName: z.string(),
  text: commentText,
  createdAt: z.number().int().nonnegative(),
  answeredBy: explainerCommentAnswerAttributionSchema.optional(),
  isOwn: z.boolean().optional(),
});

export const explainerCommentThreadSchema: z.ZodType<ExplainerCommentThread> = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  anchor: selectionAnchorSchema,
  resolvedAt: z.number().int().nonnegative().nullable(),
  addressedInVersion: z.number().int().positive().nullable(),
  messages: z.array(explainerCommentMessageSchema),
  canResolve: z.boolean(),
});

export const explainerCommentsSchema: z.ZodType<{ items: ExplainerCommentThread[] }> = z.object({
  items: z.array(explainerCommentThreadSchema),
});

export function explainerCommentsPath(workspaceId: string, entryId: string): string {
  return `${sharedExplainersPath(workspaceId, entryId)}/comments`;
}
