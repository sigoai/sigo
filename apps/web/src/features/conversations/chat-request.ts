import {
  quickReplyInputSchema,
  quickReplySendSchema,
  type InboxRequest,
  type QuickReplyInput,
  type QuickReplySend,
  type StaleRequest,
} from "@sigo/terminals/contract";

import type { RequestSettled } from "../../ui/index.ts";

/** Identity of a request as one comparable string: a new turn or a new blocked state is a new request. */
export function requestKey({ reference, createdAt, turn, blockedAt }: InboxRequest): string {
  return JSON.stringify([
    reference.environmentId,
    reference.coreId,
    reference.terminalId,
    createdAt,
    turn,
    blockedAt,
  ]);
}

/** A request card key as Quick reply input; anything outside the allowlist sends nothing. */
export function keyInput(key: string): QuickReplyInput | undefined {
  const parsed = quickReplyInputSchema.safeParse({ kind: "key", key });
  return parsed.success ? parsed.data : undefined;
}

/** Several questions' answer as one Quick reply (decision 0141); a key outside the allowlist sends nothing. */
export function keysInput(keys: readonly string[]): QuickReplySend | undefined {
  const parsed = quickReplySendSchema.safeParse({ kind: "keys", keys });
  return parsed.success ? parsed.data : undefined;
}

/**
 * Who answered a stale request and with what (decision 0092), or undefined when it simply went away (a newer request,
 * or the terminal ended). Input typed straight into the terminal carries no Sigo input, so it reads as answered there.
 */
export function settledFrom(stale: StaleRequest, local: boolean): RequestSettled | undefined {
  if (stale.status !== "handled") return undefined;
  const input = stale.handler?.input;
  if (!stale.handler || !input) return { device: null };
  const { holder } = stale.handler;
  const device =
    holder.kind === "computer"
      ? local
        ? "this computer"
        : "the computer"
      : (holder.name ?? "another device");
  return { device, answer: input.kind === "key" ? { key: input.key } : { text: input.text } };
}
