import { z } from "zod";

const statuses = [
  "not_paired",
  "connected",
  "connecting",
  "token_needed",
  "token_rejected",
  "used_elsewhere_webhook",
  "used_elsewhere_polling",
] as const;

export const chatAccountSchema: z.ZodObject<{
  id: z.ZodString;
  botId: z.ZodString;
  app: z.ZodLiteral<"telegram">;
  name: z.ZodString;
  username: z.ZodString;
  status: z.ZodEnum<{ [K in (typeof statuses)[number]]: K }>;
}> = z.object({
  id: z.string().min(1),
  botId: z.string().min(1),
  app: z.literal("telegram"),
  name: z.string().min(1),
  username: z.string().regex(/^[A-Za-z0-9_]+$/u),
  status: z.enum(statuses),
});

export type ChatAccount = z.infer<typeof chatAccountSchema>;

export const pairingLinkSchema: z.ZodObject<{ url: z.ZodString; expiresAtMs: z.ZodNumber }> =
  z.object({
    url: z.string().regex(/^https:\/\/t\.me\/[A-Za-z0-9_]+\?start=[A-Za-z0-9_-]{1,64}$/u),
    expiresAtMs: z.number().int().positive(),
  });

export type PairingLink = z.infer<typeof pairingLinkSchema>;
