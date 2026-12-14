import { topicCursorSchema } from "@sigo/relay/contract";
import {
  MAX_TERMINAL_IMAGE_BYTES,
  TERMINAL_IMAGE_CHUNK_BYTES,
  terminalImageTypeSchema,
  terminalReferenceSchema,
} from "@sigo/terminals/contract";
import { z } from "zod";

import { conversationDisplaySnapshotSchema } from "../offline-display.ts";
import { conversationUnavailableReasonSchema } from "./availability.ts";
import { conversationEntrySchema } from "./entry.ts";

// Chat channel wire contract (ADR-0012, SIGO-490). One message = one UTF-8 JSON object
// (message-framed Relay stream tunnel, like the Files channel). Validated with Zod at both ends.

export const CONVERSATIONS_CHANNEL_PATH: string = "/api/conversations/channel";
export const CONVERSATIONS_CHANNEL_PROTOCOL: string = "sigo.conversations.v1";
export const CONVERSATIONS_CHANNEL_CONTENT_TYPE: string = "application/vnd.sigo.conversations";
/** Max size of one channel message (1 MiB, aligned with the Relay stream tunnel default). */
export const MAX_CONVERSATIONS_MESSAGE_BYTES: number = 1024 * 1024;
/** Entries returned when a conversation is opened. */
// Tool calls, their results and thinking are entries too, so a page holds fewer turns than its count suggests.
export const CONVERSATIONS_OPEN_LATEST_COUNT: number = 200;
/** Entries one `older` page holds at most (still within one frame). */
export const CONVERSATIONS_OLDER_PAGE_COUNT: number = 100;
/** Max simultaneously open conversations per channel. */
export const CONVERSATIONS_MAX_SUBSCRIPTIONS: number = 8;

const requestIdSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/** Longest message the composer sends in one paste. */
export const MAX_CONVERSATION_MESSAGE_CHARS: number = 32_000;

/**
 * A message typed into the agent's terminal as one paste plus Enter (ADR-0012). Newlines and tabs are text; every other
 * control character (C0, DEL, C1, line separators, bidi controls) is refused so a message cannot smuggle keystrokes.
 */
export const conversationMessageTextSchema: z.ZodString = z
  .string()
  .min(1)
  .max(MAX_CONVERSATION_MESSAGE_CHARS)
  .regex(
    // oxlint-disable-next-line no-control-regex -- Intentionally reject control characters other than tab and newline
    /^[^\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+$/,
  )
  .refine((text) => text.trim().length > 0);

/** Images uploading at once on one channel; each is held in memory until it is saved. */
export const CONVERSATIONS_MAX_IMAGE_UPLOADS: number = 4;

/**
 * One slice of an image pasted into the composer, saved next to the terminal like terminal image paste (ADR-0027):
 * same types, 8 MiB limit and 32 KiB slices, base64 in the JSON message. `seq` names the upload; the slice with
 * `last` asks for the file to be saved.
 */
const conversationImageSliceSchema: z.ZodObject<{
  id: z.ZodNumber;
  op: z.ZodLiteral<"image">;
  seq: z.ZodNumber;
  type: typeof terminalImageTypeSchema;
  total: z.ZodNumber;
  offset: z.ZodNumber;
  data: z.ZodString;
  last: z.ZodOptional<z.ZodLiteral<true>>;
}> = z.object({
  id: requestIdSchema,
  op: z.literal("image"),
  seq: requestIdSchema,
  type: terminalImageTypeSchema,
  total: z.number().int().min(1).max(MAX_TERMINAL_IMAGE_BYTES),
  offset: z.number().int().min(0).max(MAX_TERMINAL_IMAGE_BYTES),
  data: z
    .string()
    .min(4)
    .max(Math.ceil(TERMINAL_IMAGE_CHUNK_BYTES / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  last: z.literal(true).optional(),
});

/** The user removed an image before it finished uploading. */
const conversationImageCancelSchema: z.ZodObject<{
  id: z.ZodNumber;
  op: z.ZodLiteral<"image_cancel">;
  seq: z.ZodNumber;
}> = z.object({ id: requestIdSchema, op: z.literal("image_cancel"), seq: requestIdSchema });

/** Commands a `/` in the composer can offer; the rest are left out. */
export const CONVERSATIONS_MAX_COMMANDS: number = 400;
/** Longest next-message suggestion passed on; the agents' own are one short line. */
export const CONVERSATIONS_MAX_SUGGESTION_CHARS: number = 500;

/** Longest description and input hint a command keeps. */
export const CONVERSATION_COMMAND_DESCRIPTION_CHARS: number = 300;
export const CONVERSATION_COMMAND_HINT_CHARS: number = 200;

/**
 * A slash command the agent takes: built in, or one of the user's own commands or skills. `terminal` marks one that
 * opens a dialog in the terminal, which Chat cannot show; `hint` says what to type after it (a Chat bridge's agent).
 */
export const conversationCommandSchema: z.ZodObject<{
  name: z.ZodString;
  description: z.ZodString;
  terminal: z.ZodOptional<z.ZodLiteral<true>>;
  hint: z.ZodOptional<z.ZodString>;
}> = z.object({
  name: z.string().regex(/^\w[\w:.-]{0,127}$/),
  description: z.string().max(CONVERSATION_COMMAND_DESCRIPTION_CHARS),
  terminal: z.literal(true).optional(),
  hint: z.string().min(1).max(CONVERSATION_COMMAND_HINT_CHARS).optional(),
});
export type ConversationCommand = z.infer<typeof conversationCommandSchema>;

/** Settings a conversation shows at most, and choices one setting offers at most; the rest are left out. */
export const CONVERSATIONS_MAX_CONFIG_OPTIONS: number = 16;
export const CONVERSATIONS_MAX_CONFIG_CHOICES: number = 100;

const configValueSchema: z.ZodString = z.string().min(1).max(256);

/**
 * A setting the agent supplies, shown as one selector in the composer: a Chat bridge's agent reports it (ACP
 * `configOptions`, SIGO-512); for Claude Code and Codex, Host daemon reads it from what the agent keeps (decision 0114).
 * `value` is the current choice; `category` (model, thought level, mode...) is for presentation only. `label` is what
 * the selector shows when it says more than the choice's name (`Opus 5.5` for Opus); `note` ends the menu; `more` is a
 * last item that runs an agent command in the terminal, for choices the menu does not list. A `danger` choice comes
 * last, after a rule.
 */
export const conversationConfigOptionSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  category: z.ZodOptional<z.ZodString>;
  value: z.ZodString;
  label: z.ZodOptional<z.ZodString>;
  note: z.ZodOptional<z.ZodString>;
  more: z.ZodOptional<z.ZodObject<{ name: z.ZodString; command: z.ZodString }>>;
  choices: z.ZodArray<
    z.ZodObject<{
      value: z.ZodString;
      name: z.ZodString;
      description: z.ZodOptional<z.ZodString>;
      danger: z.ZodOptional<z.ZodLiteral<true>>;
    }>
  >;
}> = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  category: z.string().min(1).max(64).optional(),
  value: configValueSchema,
  label: z.string().min(1).max(128).optional(),
  note: z.string().min(1).max(200).optional(),
  more: z
    .object({
      name: z.string().min(1).max(128),
      command: z.string().regex(/^\w[\w:.-]{0,127}$/),
    })
    .optional(),
  choices: z
    .array(
      z.object({
        value: configValueSchema,
        name: z.string().min(1).max(256),
        description: z.string().min(1).max(300).optional(),
        danger: z.literal(true).optional(),
      }),
    )
    .min(1)
    .max(CONVERSATIONS_MAX_CONFIG_CHOICES),
});
export type ConversationConfigOption = z.infer<typeof conversationConfigOptionSchema>;
const configOptionsSchema: z.ZodArray<typeof conversationConfigOptionSchema> = z
  .array(conversationConfigOptionSchema)
  .max(CONVERSATIONS_MAX_CONFIG_OPTIONS);

/**
 * Why a setting did not change: this caller may not control terminals, the agent has no settings Chat can change (it
 * reports none, or it ended), the subscription is not open, the agent refused it (or the choice is not one it
 * offers), or the outcome is unknown.
 */
export const conversationConfigFailureSchema: z.ZodEnum<{
  forbidden: "forbidden";
  unavailable: "unavailable";
  not_open: "not_open";
  failed: "failed";
  unknown: "unknown";
}> = z.enum(["forbidden", "unavailable", "not_open", "failed", "unknown"]);
export type ConversationConfigFailure = z.infer<typeof conversationConfigFailureSchema>;

const displayModeSchema: z.ZodEnum<{ metadata: "metadata"; text: "text" }> = z.enum([
  "metadata",
  "text",
]);
const displayResumeSchema: z.ZodObject<{
  mode: typeof displayModeSchema;
  cursor: z.ZodOptional<typeof topicCursorSchema>;
}> = z.object({ mode: displayModeSchema, cursor: topicCursorSchema.optional() });
const conversationResumeSchema: z.ZodObject<{
  cursor: z.ZodOptional<typeof topicCursorSchema>;
  display: z.ZodOptional<typeof displayResumeSchema>;
}> = z.object({ cursor: topicCursorSchema.optional(), display: displayResumeSchema.optional() });
export type ConversationResume = z.infer<typeof conversationResumeSchema>;

export const conversationsRequestSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"open">;
      reference: typeof terminalReferenceSchema;
      resume: z.ZodOptional<typeof conversationResumeSchema>;
    }>,
    z.ZodObject<{ id: z.ZodNumber; op: z.ZodLiteral<"close"> }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"send">;
      seq: z.ZodNumber;
      text: z.ZodString;
    }>,
    typeof conversationImageSliceSchema,
    typeof conversationImageCancelSchema,
    z.ZodObject<{ id: z.ZodNumber; op: z.ZodLiteral<"commands">; seq: z.ZodNumber }>,
    z.ZodObject<{ id: z.ZodNumber; op: z.ZodLiteral<"suggestion">; seq: z.ZodNumber }>,
    z.ZodObject<{ id: z.ZodNumber; op: z.ZodLiteral<"older">; seq: z.ZodNumber }>,
    z.ZodObject<{ id: z.ZodNumber; op: z.ZodLiteral<"stop">; seq: z.ZodNumber }>,
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"set_config">;
      seq: z.ZodNumber;
      configId: z.ZodString;
      value: z.ZodString;
    }>,
  ]
> = z.discriminatedUnion("op", [
  z.object({
    id: requestIdSchema,
    op: z.literal("open"),
    reference: terminalReferenceSchema,
    resume: conversationResumeSchema.optional(),
  }),
  /** Stops the subscription that `id` opened. */
  z.object({ id: requestIdSchema, op: z.literal("close") }),
  /** Types `text` into the terminal of the subscription `id` (open, or waiting for its first message); `seq` pairs the reply. */
  z.object({
    id: requestIdSchema,
    op: z.literal("send"),
    seq: requestIdSchema,
    text: conversationMessageTextSchema,
  }),
  conversationImageSliceSchema,
  conversationImageCancelSchema,
  /** The slash commands the agent of the subscription `id` takes, for the composer's `/` menu. */
  z.object({ id: requestIdSchema, op: z.literal("commands"), seq: requestIdSchema }),
  /** The message the agent of the subscription `id` suggests sending next, read from its own input (decision 0127). */
  z.object({ id: requestIdSchema, op: z.literal("suggestion"), seq: requestIdSchema }),
  /** The page of entries before the earliest one sent for the subscription `id` (scrolling up, ADR-0012). */
  z.object({ id: requestIdSchema, op: z.literal("older"), seq: requestIdSchema }),
  /** Stops the agent's current turn in the terminal of the subscription `id` with the program's own stop key (SIGO-511). */
  z.object({ id: requestIdSchema, op: z.literal("stop"), seq: requestIdSchema }),
  /** Switches one of the agent's settings for the subscription `id` (a Chat bridge, SIGO-512). */
  z.object({
    id: requestIdSchema,
    op: z.literal("set_config"),
    seq: requestIdSchema,
    configId: z.string().min(1).max(128),
    value: configValueSchema,
  }),
]);
export type ConversationsRequest = z.infer<typeof conversationsRequestSchema>;

export const conversationsErrorCodeSchema: z.ZodEnum<{
  invalid_request: "invalid_request";
  terminal_not_found: "terminal_not_found";
  limit_exceeded: "limit_exceeded";
  internal_error: "internal_error";
}> = z.enum(["invalid_request", "terminal_not_found", "limit_exceeded", "internal_error"]);
export type ConversationsErrorCode = z.infer<typeof conversationsErrorCodeSchema>;

/**
 * Why a message was not typed: the agent waits on a request (answer it first), this caller may not control terminals,
 * the terminal cannot take input, the subscription is not open, or the outcome is unknown (check the terminal; never resent).
 */
export const conversationSendFailureSchema: z.ZodEnum<{
  blocked: "blocked";
  forbidden: "forbidden";
  unavailable: "unavailable";
  not_open: "not_open";
  unknown: "unknown";
}> = z.enum(["blocked", "forbidden", "unavailable", "not_open", "unknown"]);
export type ConversationSendFailure = z.infer<typeof conversationSendFailureSchema>;

/**
 * Why Stop did not end the turn: core pressed the stop key but did not see the agent stop working, this caller may not
 * control terminals, the terminal cannot take input (or its agent has no way to stop from Chat yet), the subscription
 * is not open, or the outcome is unknown (check the terminal).
 */
export const conversationStopFailureSchema: z.ZodEnum<{
  not_stopped: "not_stopped";
  forbidden: "forbidden";
  unavailable: "unavailable";
  not_open: "not_open";
  unknown: "unknown";
}> = z.enum(["not_stopped", "forbidden", "unavailable", "not_open", "unknown"]);
export type ConversationStopFailure = z.infer<typeof conversationStopFailureSchema>;

/**
 * Why a pasted image was not saved: this caller may not control terminals, it is not an image of a supported type,
 * the terminal cannot take files, the subscription is not open, or saving it failed.
 */
export const conversationImageFailureSchema: z.ZodEnum<{
  forbidden: "forbidden";
  invalid: "invalid";
  unavailable: "unavailable";
  not_open: "not_open";
  failed: "failed";
}> = z.enum(["forbidden", "invalid", "unavailable", "not_open", "failed"]);
export type ConversationImageFailure = z.infer<typeof conversationImageFailureSchema>;

export const conversationsEndReasonSchema: z.ZodEnum<{
  protocol_error: "protocol_error";
  access_revoked: "access_revoked";
  session_ended: "session_ended";
  core_changed: "core_changed";
  shutdown: "shutdown";
}> = z.enum(["protocol_error", "access_revoked", "session_ended", "core_changed", "shutdown"]);
export type ConversationsEndReason = z.infer<typeof conversationsEndReasonSchema>;

export const conversationsResponseSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      id: z.ZodNumber;
      op: z.ZodLiteral<"opened">;
      conversationId: z.ZodString;
      entries: z.ZodArray<typeof conversationEntrySchema>;
      more: z.ZodOptional<z.ZodLiteral<true>>;
      images: z.ZodOptional<z.ZodLiteral<false>>;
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
  ]
> = z.discriminatedUnion("op", [
  z.object({
    id: requestIdSchema,
    op: z.literal("opened"),
    conversationId: z.string().min(1).max(256),
    entries: z.array(conversationEntrySchema),
    /** Earlier entries exist; `older` pages them in. */
    more: z.literal(true).optional(),
    /** The agent takes no images (a Chat bridge whose agent does not declare image input), so Chat attaches none. */
    images: z.literal(false).optional(),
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
  /** Claude Code's built-in commands first, then the user's own, or a Chat bridge agent's; empty for other agents. */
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
]);
export type ConversationsResponse = z.infer<typeof conversationsResponseSchema>;

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** The limit is in UTF-8 bytes as the message travels; one UTF-16 unit encodes to at most 3 bytes. */
function oversized(data: string | Uint8Array): boolean {
  if (typeof data !== "string") return data.byteLength > MAX_CONVERSATIONS_MESSAGE_BYTES;
  if (data.length * 3 <= MAX_CONVERSATIONS_MESSAGE_BYTES) return false;
  return encoder.encode(data).byteLength > MAX_CONVERSATIONS_MESSAGE_BYTES;
}

/** Parses one message against `schema`; undefined for anything invalid or oversized (fail closed). */
function decodeMessage<T>(schema: z.ZodType<T>, data: string | Uint8Array): T | undefined {
  if (oversized(data)) return undefined;
  const text = typeof data === "string" ? data : decoder.decode(data);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON: treated like any other invalid message.
    return undefined;
  }
  const parsed = schema.safeParse(json);
  return parsed.success ? parsed.data : undefined;
}

const envelopeSchema = z.object({
  id: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  op: z.string().min(1).max(64),
  seq: requestIdSchema.optional().catch(undefined),
});
const requestOps = new Set<string>(
  conversationsRequestSchema.options.map((option) => option.shape.op.value),
);
const responseOps = new Set<string>(
  conversationsResponseSchema.options.map((option) => option.shape.op.value),
);

/**
 * A well-formed message whose `op` this side does not know: the other side is newer. Each side answers or skips it
 * instead of ending the channel, so a newer client still works with an older Host daemon and the other way round. A
 * known op that fails its schema stays a protocol error (fail closed).
 */
function decodeUnknownOp(
  data: string | Uint8Array,
  known: ReadonlySet<string>,
): { readonly id: number; readonly seq: number | undefined } | undefined {
  const envelope = decodeMessage(envelopeSchema, data);
  return envelope && !known.has(envelope.op) ? { id: envelope.id, seq: envelope.seq } : undefined;
}

export function decodeUnknownConversationsRequest(
  data: string | Uint8Array,
): { readonly id: number; readonly seq: number | undefined } | undefined {
  return decodeUnknownOp(data, requestOps);
}

export function isUnknownConversationsResponse(data: string | Uint8Array): boolean {
  return decodeUnknownOp(data, responseOps) !== undefined;
}

export function decodeConversationsRequest(
  data: string | Uint8Array,
): ConversationsRequest | undefined {
  return decodeMessage(conversationsRequestSchema, data);
}

export function decodeConversationsResponse(
  data: string | Uint8Array,
): ConversationsResponse | undefined {
  return decodeMessage(conversationsResponseSchema, data);
}
