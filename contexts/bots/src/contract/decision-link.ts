import { z } from "zod";

import { botIdSchema } from "./core-schemas.ts";

/** DecisionCardId is opaque, limited in UTF-8 bytes, and never interpreted as JSON. */
export const decisionIdSchema: z.ZodString = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (value) => !/[\p{Cc}\p{Cs}]/u.test(value) && new TextEncoder().encode(value).length <= 128,
  );

export function readDecisionSearch(search: string): string | undefined {
  const match = /^\?decision=([^&#]+)$/.exec(search);
  if (!match?.[1]) return;
  try {
    const id = decodeURIComponent(match[1].replaceAll("+", " "));
    return decisionIdSchema.safeParse(id).data;
  } catch {
    return;
  }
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
