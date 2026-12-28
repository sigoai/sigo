import { z } from "zod";

export const allowedGroupSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  access: z.ZodEnum<{ answer_only: "answer_only"; read: "read" }>;
  changeModel: z.ZodBoolean;
}> = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  access: z.enum(["answer_only", "read"]),
  changeModel: z.boolean(),
});

export type AllowedGroup = z.infer<typeof allowedGroupSchema>;

type EnumOf<T extends string> = z.ZodEnum<{ [K in T]: K }>;

/** What an account can be on every chat app. */
const status = [
  "not_paired",
  "connected",
  "connecting",
  "credential_needed",
  "credential_rejected",
] as const;

/** Telegram alone lets another receiver take the messages. */
const telegramStatus = [
  "not_paired",
  "connected",
  "connecting",
  "credential_needed",
  "credential_rejected",
  "used_elsewhere_webhook",
  "used_elsewhere_polling",
] as const;

type Shared = {
  id: z.ZodString;
  botId: z.ZodString;
  name: z.ZodString;
  groups: z.ZodArray<typeof allowedGroupSchema>;
};

const shared: Shared = {
  id: z.string().min(1),
  botId: z.string().min(1),
  name: z.string().min(1),
  groups: z.array(allowedGroupSchema),
};

export const telegramAccountSchema: z.ZodObject<
  Shared & {
    app: z.ZodLiteral<"telegram">;
    username: z.ZodString;
    status: EnumOf<(typeof telegramStatus)[number]>;
  }
> = z.object({
  ...shared,
  app: z.literal("telegram"),
  username: z.string().regex(/^[A-Za-z0-9_]+$/u),
  status: z.enum(telegramStatus),
});

export type TelegramAccount = z.infer<typeof telegramAccountSchema>;

export const larkAccountSchema: z.ZodObject<
  Shared & {
    app: z.ZodLiteral<"lark">;
    region: EnumOf<"lark" | "feishu">;
    status: EnumOf<(typeof status)[number]>;
  }
> = z.object({
  ...shared,
  app: z.literal("lark"),
  region: z.enum(["lark", "feishu"]),
  status: z.enum(status),
});

export type LarkAccount = z.infer<typeof larkAccountSchema>;

/** A Bot has at most one on each chat app. */
export const chatAccountSchema: z.ZodDiscriminatedUnion<
  [typeof telegramAccountSchema, typeof larkAccountSchema],
  "app"
> = z.discriminatedUnion("app", [telegramAccountSchema, larkAccountSchema]);

export type ChatAccount = z.infer<typeof chatAccountSchema>;

export type ChatApp = ChatAccount["app"];

/** What the owner enters to connect an account. It never comes back from the computer. */
export type ChatCredential = { readonly app: "telegram"; readonly token: string };

export const pairingLinkSchema: z.ZodObject<{ url: z.ZodString; expiresAtMs: z.ZodNumber }> =
  z.object({
    url: z.string().regex(/^https:\/\/t\.me\/[A-Za-z0-9_]+\?start=[A-Za-z0-9_-]{1,64}$/u),
    expiresAtMs: z.number().int().positive(),
  });

export type PairingLink = z.infer<typeof pairingLinkSchema>;
