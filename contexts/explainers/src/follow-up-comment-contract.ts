import { z } from "zod";

import { MAX_EXPLAINER_COMMENT_LENGTH } from "./comment-contract.ts";
import { MAX_EXPLAINER_QUOTE_LENGTH, type SelectionAnchor } from "./selection-contract.ts";

export const MAX_FOLLOW_UP_COMMENT_QUOTES = 20;
export const MAX_FOLLOW_UP_COMMENT_MESSAGES = 50;
export const MAX_COMMENT_AUTHOR_LENGTH = 200;

export type FollowUpKind = "question" | "code-check";

export const followUpKindSchema: z.ZodType<FollowUpKind, FollowUpKind> = z.enum([
  "question",
  "code-check",
]);

export interface FollowUpCommentMessageQuote {
  authorName: string;
  text: string;
}

export interface FollowUpCommentQuote {
  workspaceId: string;
  entryId: string;
  threadId: string;
  authorName: string;
  anchorQuote: string;
  messages: FollowUpCommentMessageQuote[];
}

export interface PostFollowUpComment {
  id: string;
  followUpId: string;
  threadId: string;
}

const authorNameSchema = z
  .string()
  .min(1)
  .max(MAX_COMMENT_AUTHOR_LENGTH)
  .refine((value) => value === value.trim());

const messageTextSchema = z
  .string()
  .min(1)
  .max(MAX_EXPLAINER_COMMENT_LENGTH)
  .refine((value) => value === value.trim());

export const followUpCommentMessageQuoteSchema: z.ZodType<
  FollowUpCommentMessageQuote,
  FollowUpCommentMessageQuote
> = z.strictObject({
  authorName: authorNameSchema,
  text: messageTextSchema,
});

export const followUpCommentQuoteSchema: z.ZodType<FollowUpCommentQuote, FollowUpCommentQuote> =
  z.strictObject({
    workspaceId: z.string().min(1).max(256),
    entryId: z.uuid(),
    threadId: z.uuid(),
    authorName: authorNameSchema,
    anchorQuote: z.string().min(1).max(MAX_EXPLAINER_QUOTE_LENGTH),
    messages: z.array(followUpCommentMessageQuoteSchema).min(1).max(MAX_FOLLOW_UP_COMMENT_MESSAGES),
  });

export const followUpCommentQuotesSchema: z.ZodType<
  FollowUpCommentQuote[],
  FollowUpCommentQuote[]
> = z
  .array(followUpCommentQuoteSchema)
  .min(1)
  .max(MAX_FOLLOW_UP_COMMENT_QUOTES)
  .refine((quotes) => new Set(quotes.map(({ threadId }) => threadId)).size === quotes.length, {
    message: "Duplicate comment thread quotes are not allowed",
  });

export const postFollowUpCommentSchema: z.ZodType<PostFollowUpComment, PostFollowUpComment> =
  z.strictObject({
    id: z.uuid(),
    followUpId: z.uuid(),
    threadId: z.uuid(),
  });

export const CODE_CHECK_DEFAULT_QUESTION =
  "Check this Explainer against the current repository code. If it still holds with no changes needed, confirm it. If anything no longer holds, publish an updated version and explain what changed.";

export function buildCodeCheckAnchor(title: string): SelectionAnchor {
  const quote = (title.trim() || "Current code check").slice(0, MAX_EXPLAINER_QUOTE_LENGTH);
  return {
    kind: "text",
    path: "/",
    start: 0,
    end: quote.length,
    quote,
    prefix: "",
    suffix: "",
    uniqueAtCapture: false,
  };
}

export function buildCommentFollowUpPrompt(quotes: readonly FollowUpCommentQuote[]): string {
  const names = Array.from(new Set(quotes.map((item) => item.authorName.trim()).filter(Boolean)));
  if (names.length === 0) {
    return "Answer the quoted comment and update the page if it does not already cover this.";
  }
  if (names.length === 1) {
    return `Answer ${names[0]}'s quoted comment and update the page if it does not already cover this.`;
  }
  const formatted =
    names.length === 2
      ? `${names[0]} and ${names[1]}`
      : `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
  return `Answer the quoted comments from ${formatted} and update the page if needed.`;
}
