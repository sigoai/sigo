import { z } from "zod";

export const ACCOUNT_SESSIONS_PATH = "/v1/account/sessions";

/** Non-secret metadata for sessions in the caller's Account session channel. */
export const accountSessionMetadataListSchema: z.ZodArray<
  z.ZodObject<
    {
      id: z.ZodString;
      createdAt: z.ZodNumber;
      expiresAt: z.ZodNumber;
    },
    z.core.$strict
  >
> = z.array(
  z.strictObject({
    id: z.string(),
    createdAt: z.number().int(),
    expiresAt: z.number().int(),
  }),
);

export const accountSessionIdSchema: z.ZodString = z.string().min(1).max(128);
