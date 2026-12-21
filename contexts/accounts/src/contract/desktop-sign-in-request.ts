import { z } from "zod";

import { desktopComputerNameSchema } from "./desktop-sign-in.ts";
import { accountSessionSchema } from "./sign-in.ts";

export const DESKTOP_SIGN_IN_REQUESTS_PATH = "/v1/desktop/sign-in-requests";
export const DESKTOP_SIGN_IN_REQUEST_VERSION = 1;
export const DESKTOP_SIGN_IN_REQUEST_PARAM = "desktop_request";

export const desktopSignInRequestIdSchema: z.ZodString = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const desktopSignInStartSchema: z.ZodObject<{
  version: z.ZodLiteral<1>;
  challenge: z.ZodString;
  computer: z.ZodOptional<z.ZodString>;
}> = z.object({
  version: z.literal(DESKTOP_SIGN_IN_REQUEST_VERSION),
  challenge: desktopSignInRequestIdSchema,
  computer: desktopComputerNameSchema.optional(),
});
export const desktopSignInProofSchema: z.ZodObject<{ verifier: z.ZodString }> = z.object({
  verifier: desktopSignInRequestIdSchema,
});

export const desktopSignInApprovalSchema: z.ZodObject<{ accountId: z.ZodString }> = z.object({
  accountId: z.string().min(1).max(128),
});

export const desktopSignInStateSchema: z.ZodEnum<{
  waiting: "waiting";
  approved: "approved";
  complete: "complete";
  canceled: "canceled";
  expired: "expired";
}> = z.enum(["waiting", "approved", "complete", "canceled", "expired"]);

export type DesktopSignInState = z.infer<typeof desktopSignInStateSchema>;

export const desktopSignInBrowserSchema: z.ZodObject<{
  state: typeof desktopSignInStateSchema;
  computer: z.ZodOptional<z.ZodString>;
}> = z.object({
  state: desktopSignInStateSchema,
  computer: desktopComputerNameSchema.optional(),
});

export type DesktopSignInBrowserStatus = z.infer<typeof desktopSignInBrowserSchema>;

export type DesktopSignInAccount = NonNullable<z.infer<typeof accountSessionSchema>>["user"];
