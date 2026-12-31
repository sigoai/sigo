import { z } from "zod";

export const LARK_CALLBACK_PATH = "/api/auth/callback/lark";
export const LARK_AUTHORIZE_PATH = "/v1/lark/authorize";

export const larkCredentialsSchema: z.ZodObject<{ appId: z.ZodString; secret: z.ZodString }> =
  z.strictObject({
    appId: z
      .string()
      .trim()
      .regex(/^cli_[a-zA-Z0-9_-]{1,100}$/),
    secret: z.string().min(1).max(512),
  });
export const larkCompanySchema: z.ZodString = z.string().trim().min(1).max(256);
export const larkConfirmSchema: z.ZodObject<{ attempt: z.ZodUUID; company: z.ZodString }> =
  z.strictObject({
    attempt: z.uuid(),
    company: larkCompanySchema,
  });
export const larkLaunchSchema: z.ZodObject<{ attempt: z.ZodUUID; launch: z.ZodURL }> = z.object({
  attempt: z.uuid(),
  launch: z.url(),
});
export const larkSettingsSchema: z.ZodObject<{
  callback: z.ZodURL;
  app: z.ZodNullable<z.ZodObject<{ appId: z.ZodString; company: z.ZodString }>>;
}> = z.object({
  callback: z.url(),
  app: z.object({ appId: z.string(), company: larkCompanySchema }).nullable(),
});
export const larkFailureSchema: z.ZodEnum<{
  bad_id: "bad_id";
  bad_secret: "bad_secret";
  disabled: "disabled";
  unpublished: "unpublished";
  callback: "callback";
  cancelled: "cancelled";
  expired: "expired";
  failed: "failed";
  wrong_company: "wrong_company";
  identity_taken: "identity_taken";
  sign_in_again: "sign_in_again";
}> = z.enum([
  "bad_id",
  "bad_secret",
  "disabled",
  "unpublished",
  "callback",
  "cancelled",
  "expired",
  "failed",
  "wrong_company",
  "identity_taken",
  "sign_in_again",
]);
export type LarkFailure = z.infer<typeof larkFailureSchema>;
export const larkStatusSchema: z.ZodObject<{
  status: z.ZodEnum<{ waiting: "waiting"; company: "company"; failed: "failed" }>;
  company: z.ZodNullable<z.ZodString>;
  error: z.ZodNullable<typeof larkFailureSchema>;
}> = z.object({
  status: z.enum(["waiting", "company", "failed"]),
  company: larkCompanySchema.nullable(),
  error: larkFailureSchema.nullable(),
});

export const LARK_LOGIN_PATH = "/v1/lark/login";
export const LARK_DECISION_PATH = "/v1/lark/decision";
export const larkProofSchema: z.ZodString = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const larkReplacementSchema: z.ZodObject<
  typeof larkCredentialsSchema.shape & { replace: z.ZodUUID }
> = larkCredentialsSchema.extend({ replace: z.uuid() });
export const larkReplacementConfirmSchema: z.ZodObject<
  typeof larkConfirmSchema.shape & { replace: z.ZodUUID }
> = larkConfirmSchema.extend({ replace: z.uuid() });

export const larkDecisionSchema: z.ZodObject<{
  pending: typeof larkProofSchema;
  browser: typeof larkProofSchema;
  action: z.ZodEnum<{ create: "create"; link: "link"; switch: "switch" }>;
}> = z.strictObject({
  pending: larkProofSchema,
  browser: larkProofSchema,
  action: z.enum(["create", "link", "switch"]),
});

export const larkMobileClaimSchema: z.ZodObject<{ attempt: z.ZodUUID }> = z.strictObject({
  attempt: z.uuid(),
});
export const larkCallbackSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{
      lark: z.ZodLiteral<"choice">;
      pending: typeof larkProofSchema;
      company: z.ZodString;
    }>,
    z.ZodObject<{
      lark: z.ZodLiteral<"conflict">;
      pending: typeof larkProofSchema;
      name: z.ZodString;
    }>,
    z.ZodObject<{ lark: z.ZodLiteral<"mismatch">; company: z.ZodString }>,
    z.ZodObject<{
      lark: z.ZodEnum<{ cancelled: "cancelled"; failed: "failed"; verified: "verified" }>;
    }>,
  ]
> = z.discriminatedUnion("lark", [
  z.object({ lark: z.literal("choice"), pending: larkProofSchema, company: z.string() }),
  z.object({ lark: z.literal("conflict"), pending: larkProofSchema, name: z.string() }),
  z.object({ lark: z.literal("mismatch"), company: z.string() }),
  z.object({ lark: z.enum(["cancelled", "failed", "verified"]) }),
]);
