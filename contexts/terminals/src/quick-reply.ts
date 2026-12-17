import { z } from "zod";

import { controlHolderSchema, type ControlHolder } from "./control-holder.ts";
import {
  AGENT_STATES,
  inboxPermissionPromptSchema,
  inboxRequestSchema,
  type AgentState,
  type InboxPermissionPrompt,
  type InboxRequest,
} from "./inbox.ts";

// Quick reply (ADR-0007): `inbox/preview` reads the last few lines, and `inbox/reply` verifies the request is still current before taking control and sending.
// Allowed inputs are limited to an allowlisted key or a single-line text snippet; both endpoints return the same stale-request payload when expired.

/** Keys allowed in Quick reply: digits 1-9, Enter, Esc. No TUI option semantic inference is performed. */
export const QUICK_REPLY_KEYS = [
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
  "enter",
  "esc",
] as const;
export type QuickReplyKey = (typeof QUICK_REPLY_KEYS)[number];

/**
 * Text is sent as paste plus Enter; only single-line visible characters are accepted. Control characters are rejected so text cannot smuggle keystrokes:
 * C0 (including newline, Esc), DEL, C1 (including U+009B CSI), line/paragraph separators U+2028/U+2029,
 * and bidi controls that could make displayed text diverge from what is actually sent.
 */
export const MAX_QUICK_REPLY_TEXT = 1000;

export type QuickReplyInput = { kind: "key"; key: QuickReplyKey } | { kind: "text"; text: string };

export const quickReplyInputSchema: z.ZodType<QuickReplyInput> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("key"), key: z.enum(QUICK_REPLY_KEYS) }),
  z.strictObject({
    kind: z.literal("text"),
    text: z
      .string()
      .min(1)
      .max(MAX_QUICK_REPLY_TEXT)
      // oxlint-disable-next-line no-control-regex -- Intentionally reject C0/C1 control characters, DEL, line separators, and bidi controls
      .regex(/^[^\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+$/)
      .refine((text) => text.trim().length > 0),
  }),
]);

export const inboxPreviewRequestSchema: z.ZodType<{ request: InboxRequest }> = z.object({
  request: inboxRequestSchema,
});

/** Keys one Quick reply presses at most (several questions answered together, decision 0141). */
export const QUICK_REPLY_MAX_KEYS = 48;
/** Keys a sequence may also press: Tab leaves a multiple choice in Claude Code's question tool. */
export const QUICK_REPLY_SEQUENCE_KEYS: readonly [...typeof QUICK_REPLY_KEYS, "tab"] = [
  ...QUICK_REPLY_KEYS,
  "tab",
];
export type QuickReplySequenceKey = (typeof QUICK_REPLY_SEQUENCE_KEYS)[number];

const SEQUENCE_KEYS: ReadonlySet<string> = new Set(QUICK_REPLY_SEQUENCE_KEYS);

/** Whether `key` is one a reply may press, alone or in a sequence. */
export function isQuickReplySequenceKey(key: string): key is QuickReplySequenceKey {
  return SEQUENCE_KEYS.has(key);
}

/**
 * What a Quick reply sends: one input, or keys pressed one after another with a pause between them, so the agent draws
 * what one opened before the next. A sequence is recorded as handled with no input, so clients that only know one key
 * or text read it unchanged.
 */
export type QuickReplySend = QuickReplyInput | { kind: "keys"; keys: QuickReplySequenceKey[] };

export const quickReplySendSchema: z.ZodType<QuickReplySend> = z.union([
  quickReplyInputSchema,
  z.strictObject({
    kind: z.literal("keys"),
    keys: z.array(z.enum(QUICK_REPLY_SEQUENCE_KEYS)).min(1).max(QUICK_REPLY_MAX_KEYS),
  }),
]);

export const inboxReplyRequestSchema: z.ZodType<{
  request: InboxRequest;
  input: QuickReplySend;
}> = z.object({ request: inboxRequestSchema, input: quickReplySendSchema });

/** Current agent state of the terminal (shown on stale-request screens like "agent is now idle" and in reply receipts). */
export interface InboxAgent {
  state: AgentState | null;
  title: string;
  /** Timestamp when the current state began. */
  since: number | null;
}

/**
 * Party that handled this request via Sigo: the device and time of the latest Sigo takeover or input after the request entered blocked.
 * `input` is populated only when that action was a Quick reply. Input outside Sigo (such as `hc attach`) cannot be attributed, so handler is null.
 */
export interface InboxHandler {
  holder: ControlHolder;
  at: number;
  input: QuickReplyInput | null;
}

/** Reasons a request can no longer be answered. */
export const STALE_REQUEST_STATUSES = [
  "handled",
  "superseded",
  "unverifiable",
  "terminal_unavailable",
] as const;
export type StaleRequestStatus = (typeof STALE_REQUEST_STATUSES)[number];

export interface StaleRequest {
  status: StaleRequestStatus;
  /** Null when the terminal is gone or has never reported. */
  agent: InboxAgent | null;
  handler: InboxHandler | null;
}

export type InboxPreview =
  | {
      status: "current";
      tail: string[];
      agent: InboxAgent | null;
      permission?: InboxPermissionPrompt | undefined;
    }
  | StaleRequest;

export type InboxReplyResult = { status: "sent"; agent: InboxAgent | null } | StaleRequest;

const text = z.string().max(64 * 1024);
const timestamp = z.number().int().nonnegative();

const inboxAgentSchema: z.ZodType<InboxAgent> = z.object({
  state: z.enum(AGENT_STATES).nullable(),
  title: text,
  since: timestamp.nullable(),
});

const inboxHandlerSchema: z.ZodType<InboxHandler> = z.object({
  holder: controlHolderSchema,
  at: timestamp,
  input: quickReplyInputSchema.nullable(),
});

const staleRequestSchema = z.object({
  status: z.enum(STALE_REQUEST_STATUSES),
  agent: inboxAgentSchema.nullable(),
  handler: inboxHandlerSchema.nullable(),
});

export const inboxPreviewSchema: z.ZodType<InboxPreview> = z.union([
  z.object({
    status: z.literal("current"),
    tail: z.array(text).max(64),
    agent: inboxAgentSchema.nullable(),
    permission: inboxPermissionPromptSchema.optional(),
  }),
  staleRequestSchema,
]);

export const inboxReplyResultSchema: z.ZodType<InboxReplyResult> = z.union([
  z.object({ status: z.literal("sent"), agent: inboxAgentSchema.nullable() }),
  staleRequestSchema,
]);
