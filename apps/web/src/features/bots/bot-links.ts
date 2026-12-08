import { botIdSchema } from "@sigo/bots/contract";
import { z } from "zod";

export const BOT_ROUTE = "/computers/$environmentId/bots/$botId" as const;

export const botParamsSchema = z.object({
  botId: botIdSchema,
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
