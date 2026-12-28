import { botIdSchema, conversationIdSchema, decisionIdSchema } from "@sigo/bots/contract";
import { z } from "zod";

import { BOT_CONNECTORS_REQUESTS } from "./bot-home-view.ts";

export const BOT_ROUTE = "/computers/$environmentId/bots/$botId" as const;

export const botParamsSchema = z.object({
  botId: botIdSchema,
});
/** `?connectors=` opens the settings of the Bot there; the page takes it out of the address. */
export const botSearchSchema = z.object({
  decision: decisionIdSchema.optional().catch(undefined),
  outside: conversationIdSchema.optional().catch(undefined),
  connectors: z.enum(BOT_CONNECTORS_REQUESTS).optional().catch(undefined),
});

export type BotParams = z.infer<typeof botParamsSchema>;

/** Route link for a Bot's single continuous conversation inside its owning Environment workbench. */
export function botLink(environmentId: string, botId: string) {
  return {
    to: BOT_ROUTE,
    params: { environmentId, botId },
    search: {},
  };
}

export const FIRST_BOT_ROUTE = "/computers/$environmentId/bots" as const;

/** The page of the Bot that the first message makes (ADR-0118). */
export function firstBotLink(environmentId: string) {
  return { to: FIRST_BOT_ROUTE, params: { environmentId } };
}

/** Extract validated `{ environmentId, botId }` from route params; returns undefined when invalid. */
export function botFromParams(params: {
  environmentId?: string | undefined;
  botId?: string | undefined;
}): { readonly environmentId: string; readonly botId: string } | undefined {
  if (!params.environmentId) return undefined;
  const parsed = botParamsSchema.safeParse({ botId: params.botId });
  if (!parsed.success) return undefined;
  return { environmentId: params.environmentId, botId: parsed.data.botId };
}
