import { z } from "zod";

import { commentIdSchema, commentSubjectSchema } from "./comments.ts";
const accountIdSchema = z.string().min(1).max(128);

// Emoji reactions to the comments of a Task (ADR-0112). A person has one for each emoji on a comment.

export const COMMENT_REACTIONS_COLLECTION = "comment_reactions";
export const SET_COMMENT_REACTION_MUTATION = "comments.setReaction";

/** One emoji, which can take many characters. The Service checks that it is one. */
const reactionEmojiSchema: z.ZodString = z.string().min(1).max(64);

export const commentReactionSchema: z.ZodObject<{
  id: z.ZodString;
  subject: typeof commentSubjectSchema;
  commentId: z.ZodString;
  emoji: z.ZodString;
  accountId: z.ZodString;
  accountName: z.ZodNullable<z.ZodString>;
  createdAt: z.ZodNumber;
}> = z.object({
  /** `commentReactionId` of the reaction. */
  id: z.string().min(1),
  /** The subject of its comment, which it is stored with. */
  subject: commentSubjectSchema,
  commentId: commentIdSchema,
  emoji: reactionEmojiSchema,
  accountId: accountIdSchema,
  /** The person's name when they reacted. Null if unknown. */
  accountName: z.string().nullable(),
  createdAt: z.number().int().nonnegative(),
});
export type CommentReaction = z.infer<typeof commentReactionSchema>;

/** The same on every device and the Service, so that one reaction never becomes two. */
export function commentReactionId({
  commentId,
  accountId,
  emoji,
}: Pick<CommentReaction, "commentId" | "accountId" | "emoji">): string {
  return `${emoji}:${accountId}:${commentId}`;
}

/** Says what should be true and not "toggle", so that sending it twice or late does no harm. */
export const setCommentReactionInputSchema: z.ZodObject<
  { commentId: z.ZodString; emoji: z.ZodString; reacted: z.ZodBoolean },
  z.core.$strict
> = z.strictObject({
  commentId: commentIdSchema,
  emoji: reactionEmojiSchema,
  reacted: z.boolean(),
});
export type SetCommentReactionInput = z.infer<typeof setCommentReactionInputSchema>;
