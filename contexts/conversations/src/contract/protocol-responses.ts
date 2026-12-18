import { topicCursorSchema } from "@sigo/relay/contract";
import { z } from "zod";

import { conversationDisplaySnapshotSchema } from "../offline-display.ts";
import {
  conversationNeedsTerminalReasonSchema,
  conversationUnavailableReasonSchema,
} from "./availability.ts";
import { conversationEntrySchema } from "./entry.ts";
import {
  configOptionsSchema,
  CONVERSATIONS_MAX_COMMANDS,
  CONVERSATIONS_MAX_SUGGESTION_CHARS,
  conversationAnswerFailureSchema,
  conversationCommandSchema,
  conversationConfigFailureSchema,
  conversationImageFailureSchema,
  conversationSendFailureSchema,
  conversationStopFailureSchema,
  conversationsEndReasonSchema,
  conversationsErrorCodeSchema,
  MAX_CONVERSATION_MESSAGE_CHARS,
  requestIdSchema,
} from "./protocol-schemas.ts";

export const conversationsResponseSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"opened">;
      conversationId: z.ZodString;
      entries: z.ZodArray<typeof conversationEntrySchema>;
      more: z.ZodOptional<z.ZodLiteral<true>>;
      configFollows: z.ZodOptional<z.ZodLiteral<true>>;
      cursor: z.ZodOptional<typeof topicCursorSchema>;
      from: z.ZodOptional<typeof topicCursorSchema>;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"entries">;
      entries: z.ZodArray<typeof conversationEntrySchema>;
      cursor: z.ZodOptional<typeof topicCursorSchema>;
      from: z.ZodOptional<typeof topicCursorSchema>;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"display">;
      value: typeof conversationDisplaySnapshotSchema;
      cursor: typeof topicCursorSchema;
      from: z.ZodOptional<typeof topicCursorSchema>;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"not_started">;
      config: z.ZodOptional<typeof configOptionsSchema>;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"unavailable">;
      reason: typeof conversationUnavailableReasonSchema;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"error">;
      code: typeof conversationsErrorCodeSchema;
    }>,
    z.ZodObject<{
      id: z.ZodLiteral<0>;
      op: z.ZodLiteral<"end">;
      reason: typeof conversationsEndReasonSchema;
    }>,
    z.ZodObject<{ id: z.ZodNumber; op: z.ZodLiteral<"sent">; seq: z.ZodNumber }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"unsupported">;
      seq: z.ZodOptional<z.ZodNumber>;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"send_failed">;
      seq: z.ZodNumber;
      reason: typeof conversationSendFailureSchema;
      draft: z.ZodOptional<z.ZodString>;
    }>,
    z.ZodObject<{ id: z.ZodNumber; op: z.ZodLiteral<"stopped">; seq: z.ZodNumber }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"stop_failed">;
      seq: z.ZodNumber;
      reason: typeof conversationStopFailureSchema;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"image_saved">;
      seq: z.ZodNumber;
      path: z.ZodString;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"image_failed">;
      seq: z.ZodNumber;
      reason: typeof conversationImageFailureSchema;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"commands">;
      seq: z.ZodNumber;
      commands: z.ZodArray<typeof conversationCommandSchema>;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"suggestion">;
      seq: z.ZodNumber;
      text: z.ZodOptional<z.ZodString>;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"older">;
      seq: z.ZodNumber;
      entries: z.ZodArray<typeof conversationEntrySchema>;
      more: z.ZodOptional<z.ZodLiteral<true>>;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"config">;
      options: typeof configOptionsSchema;
    }>,
    z.ZodObject<{ id: z.ZodNumber; op: z.ZodLiteral<"config_set">; seq: z.ZodNumber }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"config_failed">;
      seq: z.ZodNumber;
      reason: typeof conversationConfigFailureSchema;
    }>,
    z.ZodObject<{ id: z.ZodNumber; op: z.ZodLiteral<"answered">; seq: z.ZodNumber }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"answer_failed">;
      seq: z.ZodNumber;
      reason: typeof conversationAnswerFailureSchema;
    }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"needs_terminal">;
      active: z.ZodBoolean;
      reason: z.ZodOptional<typeof conversationNeedsTerminalReasonSchema>;
    }>,
  ]
> = z.discriminatedUnion("op", [
  z.object({
    id: requestIdSchema,
    op: z.literal("opened"),
    conversationId: z.string().min(1).max(256),
    entries: z.array(conversationEntrySchema),
    /** Earlier entries exist; `older` pages them in. */
    more: z.literal(true).optional(),
    /** Initial settings follow immediately in their own frame so the entries keep their full byte budget. */
    configFollows: z.literal(true).optional(),
    cursor: topicCursorSchema.optional(),
    from: topicCursorSchema.optional(),
  }),
  z.object({
    id: requestIdSchema,
    op: z.literal("entries"),
    entries: z.array(conversationEntrySchema),
    cursor: topicCursorSchema.optional(),
    from: topicCursorSchema.optional(),
  }),
  // The agent has no conversation yet; the subscription stays open and sends `opened` once one starts.
  z.object({
    id: requestIdSchema,
    op: z.literal("display"),
    value: conversationDisplaySnapshotSchema,
    cursor: topicCursorSchema,
    from: topicCursorSchema.optional(),
  }),
  z.object({
    id: requestIdSchema,
    op: z.literal("not_started"),
    config: configOptionsSchema.optional(),
  }),
  z.object({
    id: requestIdSchema,
    op: z.literal("unavailable"),
    reason: conversationUnavailableReasonSchema,
  }),
  z.object({ id: requestIdSchema, op: z.literal("error"), code: conversationsErrorCodeSchema }),
  z.object({ id: z.literal(0), op: z.literal("end"), reason: conversationsEndReasonSchema }),
  z.object({ id: requestIdSchema, op: z.literal("sent"), seq: requestIdSchema }),
  /** A request this side does not know yet (it is older than the asker); `seq` echoes the request's own. */
  z.object({ id: requestIdSchema, op: z.literal("unsupported"), seq: requestIdSchema.optional() }),
  z.object({
    id: requestIdSchema,
    op: z.literal("send_failed"),
    seq: requestIdSchema,
    reason: conversationSendFailureSchema,
    draft: z.string().max(MAX_CONVERSATION_MESSAGE_CHARS).optional(),
  }),
  z.object({ id: requestIdSchema, op: z.literal("stopped"), seq: requestIdSchema }),
  z.object({
    id: requestIdSchema,
    op: z.literal("stop_failed"),
    seq: requestIdSchema,
    reason: conversationStopFailureSchema,
  }),
  /** The image is saved on the terminal's computer; `path` is quoted for its shell, ready to type. */
  z.object({
    id: requestIdSchema,
    op: z.literal("image_saved"),
    seq: requestIdSchema,
    path: z.string().min(1).max(4100),
  }),
  z.object({
    id: requestIdSchema,
    op: z.literal("image_failed"),
    seq: requestIdSchema,
    reason: conversationImageFailureSchema,
  }),
  /** Claude Code's built-in commands first, then the user's own; empty for other agents. */
  z.object({
    id: requestIdSchema,
    op: z.literal("commands"),
    seq: requestIdSchema,
    commands: z.array(conversationCommandSchema).max(CONVERSATIONS_MAX_COMMANDS),
  }),
  /** What the agent's input suggests sending next, when it shows one; absent otherwise and for agents without any. */
  z.object({
    id: requestIdSchema,
    op: z.literal("suggestion"),
    seq: requestIdSchema,
    text: z.string().min(1).max(CONVERSATIONS_MAX_SUGGESTION_CHARS).optional(),
  }),
  /** Entries just before the earliest sent, in transcript order; `more` while still earlier ones exist. */
  z.object({
    id: requestIdSchema,
    op: z.literal("older"),
    seq: requestIdSchema,
    entries: z.array(conversationEntrySchema),
    more: z.literal(true).optional(),
  }),
  /** The agent's settings, after `opened` and whenever they change, including before the first message. */
  z.object({
    id: requestIdSchema,
    op: z.literal("config"),
    options: configOptionsSchema,
  }),
  z.object({ id: requestIdSchema, op: z.literal("config_set"), seq: requestIdSchema }),
  z.object({
    id: requestIdSchema,
    op: z.literal("config_failed"),
    seq: requestIdSchema,
    reason: conversationConfigFailureSchema,
  }),
  /** Every key of an `answer` went in. */
  z.object({ id: requestIdSchema, op: z.literal("answered"), seq: requestIdSchema }),
  z.object({
    id: requestIdSchema,
    op: z.literal("answer_failed"),
    seq: requestIdSchema,
    reason: conversationAnswerFailureSchema,
  }),
  /** The terminal TUI entered or exited a state Chat cannot safely drive (ADR-0086, SIGO-1035). */
  z.object({
    id: requestIdSchema,
    op: z.literal("needs_terminal"),
    active: z.boolean(),
    reason: conversationNeedsTerminalReasonSchema.optional(),
  }),
]);
export type ConversationsResponse = z.infer<typeof conversationsResponseSchema>;
