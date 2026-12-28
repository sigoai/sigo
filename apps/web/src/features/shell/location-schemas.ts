import { isRelayId } from "@sigo/relay/contract";
import { z } from "zod";

// What names a page in storage. It imports no other module of the app: the account cleanup reads it, and the account
// is part of its keys.

export const id = z.string().min(1).max(256);
const environmentId = z.string().refine(isRelayId);
export const lastLocationSchemas = {
  computers: z.object({ kind: z.literal("computers") }),
  computer: z.object({
    kind: z.literal("computer"),
    environmentId,
    core: id.optional(),
    space: id.optional(),
    layoutTab: id.optional(),
  }),
  terminal: z.object({ kind: z.literal("terminal"), environmentId, coreId: id, terminalId: id }),
  bot: z.object({ kind: z.literal("bot"), environmentId, botId: id }),
  workspace: z.object({ kind: z.literal("workspace"), workspaceId: id }),
  explainer: z.object({ kind: z.literal("explainer"), explainerId: id }),
};
