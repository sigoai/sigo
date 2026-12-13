import { z } from "zod";

import { INGRESS_PUBLIC_KEY_PATTERN, sealedWebhookBoxSchema } from "../domain/sealed-box.ts";
import { botIdPattern, sha256HexPattern, uuidPattern } from "./core.ts";

export const registerWebhookRouteRequestSchema: z.ZodObject<{
  routeId: z.ZodString;
  botId: z.ZodString;
  environmentId: z.ZodString;
  ingressPublicKey: z.ZodString;
  tokenHash: z.ZodString;
}> = z.object({
  routeId: z.string().regex(uuidPattern),
  botId: z.string().regex(botIdPattern),
  environmentId: z.string().regex(uuidPattern),
  ingressPublicKey: z.string().regex(INGRESS_PUBLIC_KEY_PATTERN),
  tokenHash: z.string().regex(sha256HexPattern),
});
export type RegisterWebhookRouteRequest = z.infer<typeof registerWebhookRouteRequestSchema>;

export const repointWebhookRouteRequestSchema: z.ZodObject<{
  targetEnvironmentId: z.ZodString;
  targetIngressPublicKey: z.ZodString;
}> = z.object({
  targetEnvironmentId: z.string().regex(uuidPattern),
  targetIngressPublicKey: z.string().regex(INGRESS_PUBLIC_KEY_PATTERN),
});
export type RepointWebhookRouteRequest = z.infer<typeof repointWebhookRouteRequestSchema>;

export const sealedWebhookDeliverySchema: z.ZodObject<{
  deliveryId: z.ZodString;
  routeId: z.ZodString;
  botId: z.ZodString;
  receivedAt: z.ZodNumber;
  box: typeof sealedWebhookBoxSchema;
}> = z.object({
  deliveryId: z.string().regex(uuidPattern),
  routeId: z.string().regex(uuidPattern),
  botId: z.string().regex(botIdPattern),
  receivedAt: z.number().int().nonnegative(),
  box: sealedWebhookBoxSchema,
});
export type SealedWebhookDelivery = z.infer<typeof sealedWebhookDeliverySchema>;

export const webhookMailboxResponseSchema: z.ZodObject<{
  queuedCount: z.ZodNumber;
  deliveries: z.ZodArray<typeof sealedWebhookDeliverySchema>;
}> = z.object({
  queuedCount: z.number().int().nonnegative(),
  deliveries: z.array(sealedWebhookDeliverySchema),
});
export type WebhookMailboxResponse = z.infer<typeof webhookMailboxResponseSchema>;
