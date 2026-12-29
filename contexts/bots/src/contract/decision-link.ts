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

export function readDecisionLink(input: string):
  | {
      origin: string;
      ref: { environmentId: string; botId: string };
      decision: string;
    }
  | undefined {
  const match =
    /^https:\/\/[^/?#@\\]+\/computers\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/bots\/([^/?#]+)(\?[^#]+)$/.exec(
      input,
    );
  if (!match?.[1] || !match[3]) return;
  const bot = botIdSchema.safeParse(match[2]);
  const decision = readDecisionSearch(match[3]);
  if (!bot.success || !decision) return;
  try {
    const url = new URL(input);
    if (!input.startsWith(url.origin + "/")) return;
    return { origin: url.origin, ref: { environmentId: match[1], botId: bot.data }, decision };
  } catch {
    return;
  }
}
