import { z } from "zod";

import { taskCommentIdSchema } from "./task-comments.ts";
import { taskAccountIdSchema, taskIdSchema } from "./tasks.ts";

// Emoji reactions to the comments of a Task (ADR-0112). A person has one for each emoji on a comment.

export const TASK_COMMENT_REACTIONS_COLLECTION = "task_comment_reactions";
export const SET_TASK_COMMENT_REACTION_MUTATION = "tasks.setCommentReaction";

/** One emoji, which can take many characters. The Service checks that it is one. */
const reactionEmojiSchema: z.ZodString = z.string().min(1).max(64);

export const taskCommentReactionSchema: z.ZodObject<{
  id: z.ZodString;
  taskId: z.ZodString;
  commentId: z.ZodString;
  emoji: z.ZodString;
  accountId: z.ZodString;
  accountName: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  /** `taskCommentReactionId` of the reaction. */
  id: z.string().min(1),
  /** The Task of its comment, which it is stored with. */
  taskId: taskIdSchema,
  commentId: taskCommentIdSchema,
  emoji: reactionEmojiSchema,
  accountId: taskAccountIdSchema,
  /** The person's name when they reacted. Null if unknown. */
  accountName: z.string().nullable(),
  createdAt: z.number().int().nonnegative(),
});
export type TaskCommentReaction = z.infer<typeof taskCommentReactionSchema>;

/** The same on every device and the Service, so that one reaction never becomes two. */
export function taskCommentReactionId({
  commentId,
  accountId,
  emoji,
}: Pick<TaskCommentReaction, "commentId" | "accountId" | "emoji">): string {
  return `${emoji}:${accountId}:${commentId}`;
}

/** Says what should be true and not "toggle", so that sending it twice or late does no harm. */
export const setTaskCommentReactionInputSchema: z.ZodObject<
  { commentId: z.ZodString; emoji: z.ZodString; reacted: z.ZodBoolean },
  z.core.$strict
> = z.strictObject({
  commentId: taskCommentIdSchema,
  emoji: reactionEmojiSchema,
  reacted: z.boolean(),
});
export type SetTaskCommentReactionInput = z.infer<typeof setTaskCommentReactionInputSchema>;
