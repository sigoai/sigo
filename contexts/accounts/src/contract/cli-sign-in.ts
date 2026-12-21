import { z } from "zod";

export const CLI_SIGN_IN_REQUESTS_PATH = "/v1/cli/sign-in-requests";
export const CLI_SIGN_IN_VERSION = 1;
export const cliSignInReferenceSchema: z.ZodString = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const cliSignInStartSchema: z.ZodObject<{
  version: z.ZodLiteral<typeof CLI_SIGN_IN_VERSION>;
  challenge: z.ZodString;
}> = z.object({ version: z.literal(CLI_SIGN_IN_VERSION), challenge: cliSignInReferenceSchema });
export const cliSignInClaimSchema: z.ZodObject<{ verifier: z.ZodString }> = z.object({
  verifier: cliSignInReferenceSchema,
});
