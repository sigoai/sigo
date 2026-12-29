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

/** On Lark, what is left before pairing happens in its console, and an administrator has a say. */
const larkStatus = [
  "not_paired",
  "connected",
  "connecting",
  "credential_needed",
  "credential_rejected",
  "setup_unfinished",
  "waiting_for_approval",
  "turned_off",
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

const versionName: z.ZodString = z.string().min(1);

export const larkVersionSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ state: z.ZodLiteral<"none"> }>,
    z.ZodObject<{
      state: z.ZodEnum<{ waiting: "waiting"; refused: "refused" }>;
      name: z.ZodString;
    }>,
    z.ZodObject<{
      state: z.ZodLiteral<"published">;
      name: z.ZodString;
      missingEvents: z.ZodArray<z.ZodString>;
    }>,
  ],
  "state"
> = z.discriminatedUnion("state", [
  z.object({ state: z.literal("none") }),
  z.object({ state: z.enum(["waiting", "refused"]), name: versionName }),
  z.object({
    state: z.literal("published"),
    name: versionName,
    missingEvents: z.array(z.string().min(1)),
  }),
]);

/** What the computer could read of an app. A part it could not read is absent. */
export const larkSetupSchema: z.ZodObject<{
  missingPermissions: z.ZodOptional<z.ZodArray<z.ZodString>>;
  version: z.ZodOptional<typeof larkVersionSchema>;
}> = z.object({
  missingPermissions: z.array(z.string().min(1)).optional(),
  version: larkVersionSchema.optional(),
});

export type LarkSetup = z.infer<typeof larkSetupSchema>;

export const larkAccountSchema: z.ZodObject<
  Shared & {
    app: z.ZodLiteral<"lark">;
    region: EnumOf<"lark" | "feishu">;
    appId: z.ZodString;
    setup: z.ZodOptional<typeof larkSetupSchema>;
    status: EnumOf<(typeof larkStatus)[number]>;
  }
> = z.object({
  ...shared,
  app: z.literal("lark"),
  region: z.enum(["lark", "feishu"]),
  appId: z.string().regex(/^[A-Za-z0-9_]+$/u),
  setup: larkSetupSchema.optional(),
  status: z.enum(larkStatus),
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
export type ChatCredential =
  | { readonly app: "telegram"; readonly token: string }
  | {
      readonly app: "lark";
      readonly region: LarkAccount["region"];
      readonly appId: string;
      readonly appSecret: string;
    };

export const pairingLinkSchema: z.ZodObject<{ url: z.ZodString; expiresAtMs: z.ZodNumber }> =
  z.object({
    url: z.string().regex(/^https:\/\/t\.me\/[A-Za-z0-9_]+\?start=[A-Za-z0-9_-]{1,64}$/u),
    expiresAtMs: z.number().int().positive(),
  });

export type PairingLink = z.infer<typeof pairingLinkSchema>;

/** Lark's link only opens the chat with the Bot. The owner sends the code there. */
export const pairingCodeSchema: z.ZodObject<{
  url: z.ZodString;
  code: z.ZodString;
  expiresAtMs: z.ZodNumber;
}> = z.object({
  url: z
    .string()
    .regex(
      /^https:\/\/applink\.(?:larksuite\.com|feishu\.cn)\/client\/bot\/open\?appId=[A-Za-z0-9_]+$/u,
    ),
  code: z.string().regex(/^\d{6}$/u),
  expiresAtMs: z.number().int().positive(),
});

export type PairingCode = z.infer<typeof pairingCodeSchema>;
