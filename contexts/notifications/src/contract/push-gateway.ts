import { z } from "zod";

import {
  PUSH_BOT_QUESTION_CATEGORY,
  PUSH_PLACEHOLDER,
  PUSH_PLACEHOLDER_BODIES,
  PUSH_REQUEST_CATEGORY,
  pushEnvelopeSchema,
  pushRegistrationSchema,
} from "./push-content.ts";

// ---- Push gateway (service notifications): Host daemon hands sealed deliveries to the gateway, which swaps in the token and forwards to Expo Push. ----
// All paths live under `/v1/push/environments/<environmentId>/` and are signed by the environment's private key (relay's `environmentRequestMessage`).
// The gateway stores only push tokens and forwarding records; deduplication, read state, and resolution remain on the environment.

export const PUSH_GATEWAY_PREFIX = "/v1/push/environments/";

export type PushGatewayRoute =
  | { environmentId: string; action: "registration"; device: string }
  | { environmentId: string; action: "send" | "receipts" | "live-activity" };

const GATEWAY_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** `PUT` / `DELETE` a device registration, `POST` send / receipts, `PUT` / `DELETE` Live Activity reports. */
export function pushGatewayPath(
  environmentId: string,
  ...rest: ["registrations", string] | ["send"] | ["receipts"] | ["live-activity"]
): string {
  return PUSH_GATEWAY_PREFIX + [environmentId, ...rest].map(encodeURIComponent).join("/");
}

export function readPushGatewayPath(pathname: string): PushGatewayRoute | undefined {
  if (!pathname.startsWith(PUSH_GATEWAY_PREFIX)) return;
  const [environmentId, action, device, extra] = pathname
    .slice(PUSH_GATEWAY_PREFIX.length)
    .split("/");
  if (!environmentId || !GATEWAY_ID.test(environmentId) || extra !== undefined) return;
  if (action === "registrations" && device && GATEWAY_ID.test(device))
    return { environmentId, action: "registration", device };
  if (
    (action === "send" || action === "receipts" || action === "live-activity") &&
    device === undefined
  )
    return { environmentId, action };
}

/** `PUT registrations/<device>`: carries only token and platform; encryption keys stay on the environment. */
export const pushGatewayRegistrationSchema: z.ZodObject<{
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
}> = pushRegistrationSchema.pick({ token: true, platform: true }).strict();
export type PushGatewayRegistration = z.infer<typeof pushGatewayRegistrationSchema>;

/** `PUT account-devices/<device>`: a development build of the app adds `development`, and may then receive from development Environments. */
export const accountPushRegistrationSchema: z.ZodObject<{
  token: z.ZodString;
  platform: z.ZodEnum<{ ios: "ios"; android: "android" }>;
  development: z.ZodDefault<z.ZodBoolean>;
  encryptionKey: z.ZodOptional<z.ZodString>;
}> = pushGatewayRegistrationSchema.extend({
  development: z.boolean().default(false),
  encryptionKey: pushRegistrationSchema.shape.encryptionKey.optional(),
});
export type AccountPushRegistration = z.input<typeof accountPushRegistrationSchema>;

/**
 * Expo Push message sent to the gateway (without `to`): accepts only environment-sealed alerts with placeholder visible copy,
 * preventing the gateway from being abused to forward plaintext.
 */
export const sealedPushMessageSchema: z.ZodObject<{
  ttl: z.ZodNumber;
  priority: z.ZodEnum<{ high: "high"; normal: "normal" }>;
  data: typeof pushEnvelopeSchema;
  title: z.ZodOptional<z.ZodLiteral<"Sigo">>;
  body: z.ZodOptional<
    z.ZodEnum<{
      "New notification. Open Sigo to view.": "New notification. Open Sigo to view.";
      "有新提醒，打开应用查看。": "有新提醒，打开应用查看。";
    }>
  >;
  mutableContent: z.ZodOptional<z.ZodLiteral<true>>;
  interruptionLevel: z.ZodOptional<
    z.ZodEnum<{ "time-sensitive": "time-sensitive"; active: "active"; passive: "passive" }>
  >;
  badge: z.ZodOptional<z.ZodNumber>;
  categoryId: z.ZodOptional<
    z.ZodEnum<{ "sigo.request": "sigo.request"; "sigo.bot.question": "sigo.bot.question" }>
  >;
  collapseId: z.ZodOptional<z.ZodString>;
}> = z
  .object({
    ttl: z
      .number()
      .int()
      .min(0)
      .max(28 * 24 * 60 * 60),
    priority: z.enum(["high", "normal"]),
    data: pushEnvelopeSchema,
    title: z.literal(PUSH_PLACEHOLDER.title).optional(),
    body: z.enum(PUSH_PLACEHOLDER_BODIES).optional(),
    mutableContent: z.literal(true).optional(),
    interruptionLevel: z.enum(["time-sensitive", "active", "passive"]).optional(),
    badge: z.number().int().min(0).max(9999).optional(),
    categoryId: z.enum([PUSH_REQUEST_CATEGORY, PUSH_BOT_QUESTION_CATEGORY]).optional(),
    collapseId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
  })
  .strict();
export type SealedPushMessage = z.infer<typeof sealedPushMessageSchema>;

/** `POST send`: `id` identifies this forward (primary key of the forward record; replays are rejected), and `device` points to the gateway registration. */
export const pushGatewaySendSchema: z.ZodObject<{
  id: z.ZodUUID;
  device: z.ZodString;
  message: typeof sealedPushMessageSchema;
}> = z
  .object({ id: z.uuid(), device: z.string().regex(GATEWAY_ID), message: sealedPushMessageSchema })
  .strict();
export type PushGatewaySend = z.infer<typeof pushGatewaySendSchema>;

/** `POST receipts`: query only tickets forwarded by this environment through the gateway. */
export const pushGatewayReceiptsSchema: z.ZodObject<{
  ids: z.ZodArray<z.ZodString>;
}> = z.object({ ids: z.array(z.string().min(1).max(128)).min(1).max(1000) }).strict();

/** Gateway-specific error responses; missing routes (older services without the gateway) return a plain 404 without a JSON body. */
export const pushGatewayErrorSchema: z.ZodObject<{
  error: z.ZodEnum<{
    invalid_request: "invalid_request";
    invalid_signature: "invalid_signature";
    invalid_credential: "invalid_credential";
    device_not_registered: "device_not_registered";
    development_build_required: "development_build_required";
    duplicate: "duplicate";
    provider_unavailable: "provider_unavailable";
    rate_limited: "rate_limited";
  }>;
}> = z.object({
  error: z.enum([
    "invalid_request",
    "invalid_signature",
    "invalid_credential",
    "device_not_registered",
    "development_build_required",
    "duplicate",
    "provider_unavailable",
    "rate_limited",
  ]),
});
export type PushGatewayError = z.infer<typeof pushGatewayErrorSchema>;
