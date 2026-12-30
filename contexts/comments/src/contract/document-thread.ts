import { z } from "zod";

import {
  commentIdSchema,
  commentThreadViewSchema,
  documentCommentAnchorSchema,
} from "./comments.ts";
import { subjectUnreadSchema } from "./updates.ts";

export const GET_DOCUMENT_THREAD_QUERY = "comments.getDocumentThread";
export const getDocumentThreadInputSchema: z.ZodObject<
  {
    documentId: z.ZodUUID;
    commentId: z.ZodString;
  },
  z.core.$strict
> = z.strictObject({ documentId: z.uuid(), commentId: commentIdSchema });

export const documentThreadSchema: z.ZodObject<{
  document: z.ZodObject<{ id: z.ZodUUID; title: z.ZodString }>;
  anchor: z.ZodNullable<
    z.ZodObject<Pick<typeof documentCommentAnchorSchema.shape, "quote" | "state">>
  >;
  commentThreads: z.ZodArray<typeof commentThreadViewSchema>;
  unread: z.ZodNullable<typeof subjectUnreadSchema>;
}> = z.object({
  document: z.object({ id: z.uuid(), title: z.string() }),
  anchor: z
    .object({
      quote: documentCommentAnchorSchema.shape.quote,
      state: documentCommentAnchorSchema.shape.state,
    })
    .nullable(),
  commentThreads: z.array(commentThreadViewSchema).max(1),
  unread: subjectUnreadSchema.nullable(),
});
export type DocumentThread = z.infer<typeof documentThreadSchema>;
