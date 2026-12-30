import { z } from "zod";

import {
  commentSubjectInputSchema,
  commentSubjectSchema,
  type CommentSubject,
} from "./comments.ts";

// Who follows a subject (ADR-0112, decision 0215). Members and Guests see it, and hear about the subject.

export const COMMENT_FOLLOWERS_COLLECTION = "comment_followers";
export const SET_FOLLOWING_MUTATION = "comments.setFollowing";

/** One person who follows one subject. Someone who stopped has no row: that is only for the Service to know. */
export const followerSchema: z.ZodObject<{
  id: z.ZodString;
  subject: typeof commentSubjectSchema;
  accountId: z.ZodString;
}> = z.object({
  /** `followerId` of the other two. */
  id: z.string().min(1),
  subject: commentSubjectSchema,
  accountId: z.string().min(1).max(128),
});
export type Follower = z.infer<typeof followerSchema>;

/** The same on every device and in the Service, so that following twice is one row. */
export function followerId(subject: CommentSubject, accountId: string): string {
  return `${subjectKey(subject)}:${accountId}`;
}

/** Follows a subject, or stops. A person who stopped is not made to follow it again by anything but this. */
export const setFollowingInputSchema: z.ZodObject<
  { subject: typeof commentSubjectSchema; following: z.ZodBoolean },
  z.core.$strict
> = z.strictObject({ subject: commentSubjectInputSchema, following: z.boolean() });
export type SetFollowingInput = z.infer<typeof setFollowingInputSchema>;

export const setFollowingResultSchema: z.ZodObject<{ following: z.ZodBoolean }> = z.object({
  following: z.boolean(),
});
export type SetFollowingResult = z.infer<typeof setFollowingResultSchema>;

export function subjectKey(subject: CommentSubject): string {
  return `${subject.kind}:${subject.id}`;
}

export function subjectFromKey(key: string): CommentSubject {
  const i = key.indexOf(":");
  return commentSubjectSchema.parse({ kind: key.slice(0, i), id: key.slice(i + 1) });
}
