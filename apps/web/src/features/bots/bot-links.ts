import { botIdSchema, conversationIdSchema, decisionIdSchema } from "@sigo/bots/contract";
import { z } from "zod";

import { BOT_CONNECTORS_REQUESTS } from "./bot-home-view.ts";

export const BOT_ROUTE = "/computers/$environmentId/bots/$botId" as const;

export const botParamsSchema = z.object({
  botId: botIdSchema,
});
/**
 * `?connectors=` opens the settings of the Bot there; the page takes it out of the address. `?conversation=` names the
 * Side conversation that stands in the place of the Main conversation, `new` for one that is
 * not begun, or `waiting` for the one that waits longest for the owner. `?task=` opens the page of a Task, and
 * `?message=` is the `seq` of a message in the conversation that the address names. Both are read from the text of the
 * address (`readBotPlace`).
 */
export const botSearchSchema = z.object({
  decision: decisionIdSchema.optional().catch(undefined),
  conversation: conversationIdSchema.optional().catch(undefined),
  outside: conversationIdSchema.optional().catch(undefined),
  task: z.unknown().optional(),
  message: z.unknown().optional(),
  connectors: z.enum(BOT_CONNECTORS_REQUESTS).optional().catch(undefined),
});

export type BotParams = z.infer<typeof botParamsSchema>;

/** Route link for a Bot inside its owning Environment workbench: its Main conversation when none is named. */
export function botLink(environmentId: string, botId: string, conversation?: string) {
  return {
    to: BOT_ROUTE,
    params: { environmentId, botId },
    search: conversation === undefined ? {} : { conversation },
  };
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
