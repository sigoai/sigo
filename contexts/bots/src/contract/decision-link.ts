import { z } from "zod";

import { botIdSchema, conversationIdSchema } from "./core-schemas.ts";

/** DecisionCardId is opaque, limited in UTF-8 bytes, and never interpreted as JSON. */
export const decisionIdSchema: z.ZodString = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) => !/[\p{Cc}\p{Cs}]/u.test(value) && new TextEncoder().encode(value).length <= 128,
  );

/**
 * One value of the search of an address, beside whatever else the address carries. It is read from
 * the text as it stands, never as a number or as JSON. A name that stands twice names nothing.
 */
function readSearchId(search: string, name: string, schema: z.ZodString): string | undefined {
  if (!search.startsWith("?")) return;
  const named = search
    .slice(1)
    .split("#", 1)[0]
    ?.split("&")
    .filter((pair) => pair.startsWith(name + "="));
  if (named?.length !== 1 || !named[0]) return;
  try {
    const id = decodeURIComponent(named[0].slice(name.length + 1).replaceAll("+", " "));
    return schema.safeParse(id).data;
  } catch {
    return;
  }
}

/** The decision that the search of an address names. */
export function readDecisionSearch(search: string): string | undefined {
  return readSearchId(search, "decision", decisionIdSchema);
}

/** The conversation of a Bot with its owner that the search of an address names. None is the Main conversation. */
export function readConversationSearch(search: string): string | undefined {
  return readSearchId(search, "conversation", conversationIdSchema);
}

/** The place of a message in its conversation. Nothing else than a whole number from 1 names one. */
export const messageSeqSchema: z.ZodString = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .refine((seq) => Number(seq) <= 0xffff_ffff);

/** A place on the page of a Bot: a conversation, and maybe one message in it. */
export interface BotPlace {
  /** A card, or a Routine conversation as `routine:<routine>:<turn>`. */
  readonly decision?: string;
  /** A Side conversation. Main is named by none of the three. */
  readonly conversation?: string;
  /** The Task whose conversation it is. */
  readonly task?: string;
  /** The `seq` of the message. */
  readonly message?: number;
}

/** The place that the search of an address names. What cannot be read is left out. */
export function readBotPlace(search: string): BotPlace {
  const decision = readDecisionSearch(search);
  const conversation = readConversationSearch(search);
  const task = readSearchId(search, "task", decisionIdSchema);
  const message = readSearchId(search, "message", messageSeqSchema);
  return {
    ...(decision !== undefined && { decision }),
    ...(conversation !== undefined && { conversation }),
    ...(task !== undefined && { task }),
    ...(message !== undefined && { message: Number(message) }),
  };
}

/** A link to a place on the page of a Bot, as Sigo writes it in a chat app and a Bot in its answers. */
export interface BotPlaceLink {
  readonly origin: string;
  readonly ref: { readonly environmentId: string; readonly botId: string };
  readonly place: BotPlace;
}

export function readBotPlaceLink(input: string): BotPlaceLink | undefined {
  const match =
    /^https:\/\/[^/?#@\\]+\/computers\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/bots\/([^/?#]+)(\?[^#]+)$/.exec(
      input,
    );
  if (!match?.[1] || !match[3]) return;
  const bot = botIdSchema.safeParse(match[2]);
  const place = readBotPlace(match[3]);
  if (!bot.success || Object.keys(place).length === 0) return;
  try {
    const url = new URL(input);
    if (!input.startsWith(url.origin + "/")) return;
    return { origin: url.origin, ref: { environmentId: match[1], botId: bot.data }, place };
  } catch {
    return;
  }
}
