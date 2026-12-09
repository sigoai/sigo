import { z } from "zod";

// Unified conversation entry (ADR-0012). SIGO-490 carries only user messages and assistant text;
// later tickets add thinking, tool calls, and notices as new kinds.
export const conversationEntrySchema: z.ZodObject<{
  id: z.ZodString;
  kind: z.ZodEnum<{ user: "user"; assistant: "assistant" }>;
  text: z.ZodString;
  at: z.ZodOptional<z.ZodString>;
}> = z.object({
  /** Stable source ID (transcript record uuid) used for incremental deduplication. */
  id: z.string().min(1).max(256),
  kind: z.enum(["user", "assistant"]),
  text: z.string(),
  at: z.string().max(64).optional(),
});
export type ConversationEntry = z.infer<typeof conversationEntrySchema>;
