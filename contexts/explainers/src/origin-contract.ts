import { z } from "zod";

const originId = z.string().min(1).max(256);

export interface ExplainerOrigin {
  environmentId?: string | undefined;
  terminal?: { coreId: string; address: string } | undefined;
  conversation?: { agent: "claude-code" | "codex"; id: string } | undefined;
  repository?: { root: string; commit: string } | undefined;
}

export const explainerOriginSchema: z.ZodType<ExplainerOrigin, ExplainerOrigin> = z.object({
  environmentId: originId.optional(),
  terminal: z.object({ coreId: originId, address: originId }).optional(),
  conversation: z.object({ agent: z.enum(["claude-code", "codex"]), id: originId }).optional(),
  repository: z
    .object({
      root: z.string().min(1).max(4096),
      commit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
    })
    .optional(),
});
