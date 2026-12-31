import {
  inboxRequestSchema,
  terminalReferenceSchema,
  type InboxRequest,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { z } from "zod";

import { workspacePushPayloadSchema, type WorkspacePushPayload } from "./workspace-push.ts";

/** Platform of the push registration: iOS carries placeholder copy rewritten by Notification Service Extension; Android uses data messages. */
export const PUSH_PLATFORMS = ["ios", "android"] as const;
export type PushPlatform = (typeof PUSH_PLATFORMS)[number];

export const pushRegistrationSchema: z.ZodObject<{
  registration: z.ZodUUID;
  encryptionKey: z.ZodString;
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
  doneOnlyWhenAway: z.ZodDefault<z.ZodBoolean>;
}> = z.object({
  registration: z.uuid(),
  encryptionKey: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
  token: z
    .string()
    .max(256)
    .regex(/^(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]+\]$/),
  platform: z.enum(PUSH_PLATFORMS),
  /**
   * Settings "Done - Only notify when away": when enabled, skip Done pushes while the computer is in use (desktop reports active).
   * Older app registrations lack this field and default to enabled.
   */
  doneOnlyWhenAway: z.boolean().default(true),
});
export type PushRegistration = z.infer<typeof pushRegistrationSchema>;
/** Registration input shape: `doneOnlyWhenAway` may be omitted (older app versions). */
export type PushRegistrationInput = z.input<typeof pushRegistrationSchema>;

/**
 * Maximum length of sealed payload (base64). APNs and Expo cap total push size at 4 KB; with `aps` and registration ID included,
 * 3 KB is reserved for the ciphertext itself, and the sender trims trailing lines if exceeded.
 */
export const MAX_SEALED_PUSH_LENGTH = 3072;

export const pushEnvelopeSchema: z.ZodObject<{
  registration: z.ZodUUID;
  sealed: z.ZodBase64;
}> = z.object({
  registration: z.uuid(),
  sealed: z.base64().min(40).max(MAX_SEALED_PUSH_LENGTH),
});

export function pushAssociatedData(registration: string) {
  return `Sigo push v1\n${registration}`;
}

export const pushTargetSchema: z.ZodObject<{
  deliveryId: z.ZodUUID;
}> = z.object({ deliveryId: z.uuid() });

/** Three pushable agent states, each with its own alert tier: Needs you, Error, and Done. */
export const PUSH_ALERT_STATES = ["blocked", "error", "done"] as const;
export type PushAlertState = (typeof PUSH_ALERT_STATES)[number];

/**
 * Visible placeholder copy for encrypted pushes (no terminal content; decrypted on device).
 * Temporarily accepts both the new English placeholder and legacy Chinese placeholder so
 * Relay Workers and Host daemons remain interoperable across rolling upgrades (ADR-0029).
 */
export const PUSH_PLACEHOLDER_BODIES = [
  "New notification. Open Sigo to view.",
  "有新提醒，打开应用查看。",
] as const;
export const PUSH_PLACEHOLDER: {
  readonly title: "Sigo";
  readonly body: "New notification. Open Sigo to view.";
} = { title: "Sigo", body: PUSH_PLACEHOLDER_BODIES[0] };
/** Fallback copy shown when the device cannot decrypt the sealed push payload. */
export const PUSH_UNREADABLE = {
  title: "Sigo",
  body: "Unable to decrypt this notification. Open Sigo to re-enable notifications.",
} as const;

/** States allowed in sealed content: in addition to the three alert tiers, `handled` replaces the original notification after handling elsewhere. */
export const PUSH_CONTENT_STATES = ["blocked", "error", "done", "handled"] as const;
export type PushContentState = (typeof PUSH_CONTENT_STATES)[number];

/**
 * iOS notification category: Needs you alerts include action buttons (1, 2, Return), text reply, mark read, and snooze.
 * Attached via `categoryId` in the push on iOS, attached upon decryption before display on Android, and stripped by NSE when replacing with "Handled elsewhere".
 */
export const PUSH_REQUEST_CATEGORY = "sigo.request";

/** Pairing is a security notice independent of the Bot notification mute. */
export const BOT_PUSH_CATEGORIES = [
  "guardrail",
  "delivery",
  "error",
  "question",
  "pairing",
] as const;
export type BotPushCategory = (typeof BOT_PUSH_CATEGORIES)[number];

/**
 * Lock-screen quick-reply category restricted solely to Bot `question` cards (Decision 0053).
 * Guardrail, delivery, and error notifications must never carry lock-screen approval or quick-reply actions.
 */
export const PUSH_BOT_QUESTION_CATEGORY = "sigo.bot.question";

export interface BotPushOption {
  key: string;
  label: string;
}

export const botPushOptionSchema: z.ZodType<BotPushOption> = z.object({
  key: z.string().min(1).max(32),
  label: z.string().min(1).max(120),
});

export interface BotPushTarget {
  environmentId: string;
  botId: string;
  botName: string;
  /**
   * The Side conversation that the card is in, so that a tap opens it. Absent from a computer older than SIGO-1485, and
   * when the card is in another conversation, which `cardId` leads to.
   */
  conversationId?: string | undefined;
  cardId: string;
  cardVersion: number;
  taskId?: string | undefined;
  taskNumber?: number | undefined;
  category: BotPushCategory;
  /** Quick-reply options populated ONLY for `question` cards. */
  options?: BotPushOption[] | undefined;
}

export const botPushTargetSchema: z.ZodType<BotPushTarget> = z.object({
  environmentId: z.string().min(1),
  botId: z.string().min(1),
  botName: z.string().min(1),
  conversationId: z.string().min(1).optional(),
  cardId: z.string().min(1),
  cardVersion: z.number().int().min(0),
  taskId: z.string().min(1).optional(),
  taskNumber: z.number().int().min(1).optional(),
  category: z.enum(BOT_PUSH_CATEGORIES),
  options: z.array(botPushOptionSchema).max(3).optional(),
});

/**
 * Plaintext sealed inside a push: delivery ID, state, title, question text, and trailing lines. `thread` is an opaque terminal or Bot identifier
 * used to group notifications. `request` is present only for terminal Needs you (and its replacement `handled`) to support lock-screen quick reply;
 * `terminal` names the terminal of the other terminal alerts, so that a tap opens it without asking the computer first;
 * `bot` is present for Bot alerts and chat account pairing notices;
 * `collapse` is an opaque replacement key for the same request/card: used as `collapseId` on iOS and notification tag on Android to replace the original notification once handled elsewhere.
 */
const workspaceTargetSchema: z.ZodObject<{
  service: z.ZodString;
  workspaceId: z.ZodString;
  taskId: z.ZodNullable<z.ZodString>;
  documentId: z.ZodOptional<z.ZodString>;
  commentId: z.ZodNullable<z.ZodString>;
  reason: z.ZodString;
  through: z.ZodOptional<z.ZodNumber>;
}> = z
  .object({
    service: z.string().min(1),
    workspaceId: z.string().min(1),
    taskId: z.string().min(1).nullable(),
    documentId: z.string().min(1).optional(),
    commentId: z.string().min(1).nullable(),
    reason: z.string().min(1),
    through: z.number().int().positive().optional(),
  })
  .refine(
    ({ taskId, documentId, commentId }) => !documentId || (taskId === null && commentId !== null),
  );

export type WorkspacePushTarget = z.infer<typeof workspaceTargetSchema>;

export interface PushContent {
  workspace?: WorkspacePushTarget | undefined;
  membership?: WorkspacePushPayload | undefined;
  deliveryId: string;
  state: PushContentState;
  title: string;
  message: string | null;
  tail: string[];
  thread: string;
  request: InboxRequest | null;
  terminal?: TerminalReference | null | undefined;
  collapse: string | null;
  bot?: BotPushTarget | null | undefined;
}

/** Computers released from 2026-12-18 to 2026-12-31 call the terminal `address` in a push. */
const pushTerminalSchema = z.preprocess(
  (value) =>
    typeof value === "object" && value !== null && "address" in value
      ? { terminalId: value.address, ...value }
      : value,
  terminalReferenceSchema,
);

export const pushContentSchema: z.ZodType<PushContent> = z.object({
  workspace: workspaceTargetSchema.optional(),
  membership: workspacePushPayloadSchema.optional(),
  deliveryId: z.uuid(),
  state: z.enum(PUSH_CONTENT_STATES),
  title: z.string(),
  message: z.string().nullable(),
  tail: z.array(z.string()),
  thread: z.string(),
  // Pushes prior to SIGO-80 omit these two fields.
  request: inboxRequestSchema.extend({ reference: pushTerminalSchema }).nullable().default(null),
  terminal: pushTerminalSchema.nullable().optional(),
  collapse: z.string().max(64).nullable().default(null),
  // Pushes prior to SIGO-378 omit `bot`.
  bot: botPushTargetSchema.nullable().default(null),
});

const STATE_LABELS: Record<PushContentState, string> = {
  blocked: "Needs you",
  error: "Error",
  done: "Done",
  handled: "Handled elsewhere",
};

const BOT_CATEGORY_LABELS: Record<BotPushCategory, string> = {
  guardrail: "Guardrail awaiting approval",
  delivery: "Delivery awaiting review",
  error: "Task failed",
  question: "Question",
  pairing: "Chat account paired",
};

/** Decrypted alert title and body; the Swift implementation in the iOS extension matches this exact format. */
export function pushAlertText(content: PushContent): { title: string; body: string } {
  if (content.state === "handled") return { title: content.title, body: STATE_LABELS.handled };
  const fallback = content.bot
    ? BOT_CATEGORY_LABELS[content.bot.category]
    : STATE_LABELS[content.state];
  return {
    title: content.title,
    body: [content.message?.trim() || fallback, ...content.tail].join("\n"),
  };
}
