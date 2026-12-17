import { inboxRequestSchema, terminalReferenceSchema } from "@sigo/terminals/contract";
import { z } from "zod";

import { pushTargetSchema } from "./push-content.ts";

export const inboxTargetSchema: z.ZodUnion<
  readonly [
    z.ZodObject<{
      deliveryId: z.ZodUUID;
    }>,
    z.ZodObject<{
      request: z.ZodObject<{
        reference: z.ZodObject<{
          environmentId: z.ZodString;
          coreId: z.ZodString;
          terminalId: z.ZodString;
        }>;
        createdAt: z.ZodNumber;
        turn: z.ZodNumber;
        blockedAt: z.ZodNumber;
      }>;
    }>,
    z.ZodObject<{
      terminal: z.ZodObject<{
        environmentId: z.ZodString;
        coreId: z.ZodString;
        terminalId: z.ZodString;
      }>;
    }>,
  ]
> = z.union([
  pushTargetSchema,
  z.object({ request: inboxRequestSchema }),
  z.object({ terminal: terminalReferenceSchema }),
]);
export type InboxTarget = z.infer<typeof inboxTargetSchema>;

export const deliverySchema: z.ZodObject<{
  state: z.ZodEnum<{
    unknown: "unknown";
    pending: "pending";
    submitted: "submitted";
    provider_accepted: "provider_accepted";
    failed: "failed";
    suppressed: "suppressed";
  }>;
  readAt: z.ZodNullable<z.ZodNumber>;
  handledAt: z.ZodNullable<z.ZodNumber>;
}> = z.object({
  // suppressed: a device was viewing this terminal in the foreground, or the computer was active when the device only wanted Done-when-away; no push sent, recorded only for deduplication.
  state: z.enum(["pending", "submitted", "provider_accepted", "failed", "unknown", "suppressed"]),
  readAt: z.number().int().nullable(),
  handledAt: z.number().int().nullable(),
});
