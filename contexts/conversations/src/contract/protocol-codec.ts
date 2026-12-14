import { z } from "zod";

import { conversationsResponseSchema, type ConversationsResponse } from "./protocol-responses.ts";
import {
  MAX_CONVERSATIONS_MESSAGE_BYTES,
  conversationsRequestSchema,
  requestIdSchema,
  type ConversationsRequest,
} from "./protocol-schemas.ts";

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
