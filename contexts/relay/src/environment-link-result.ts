import { z } from "zod";

import { isRelayId } from "./relay-id.ts";

export const environmentLinkGenerationSchema: z.ZodString = z
  .string()
  .refine((value) => isRelayId(value) || /^legacy-\d+$/.test(value));

/** Registration succeeded: 200 `{ environmentId }`. */
export const environmentLinkedSchema: z.ZodObject<{ environmentId: z.ZodString }> = z.object({
  environmentId: z.string(),
});

/** The link that already has the place of the computer that wants to link. */
export const activeComputerSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodString;
  generation: typeof environmentLinkGenerationSchema;
}> = z.object({
  id: z.string(),
  name: z.string(),
  generation: environmentLinkGenerationSchema,
});
export type ActiveComputer = z.infer<typeof activeComputerSchema>;

/** Why an Environment ID is unavailable: another Account owns it, or this Account holds it under an older identity key. */
export const environmentTakenReasonSchema: z.ZodEnum<{
  other_account: "other_account";
  key_changed: "key_changed";
}> = z.enum(["other_account", "key_changed"]);
export type EnvironmentTakenReason = z.infer<typeof environmentTakenReasonSchema>;

/**
 * Stable error codes for failed registration: `session_required` (401), `invalid_request` / `invalid_proof` (400),
 * `quota_reached` (403, includes the account's environment quota), `environment_taken` (409, with `reason`: the environment
 * belongs to another account, or this account's record holds an older key; older Services omit `reason`),
 * `computer_active` (409, with `computer`: another Environment on the same computer has its place and is running, or
 * `replaces` named a link that no longer has it; ask, then send the request again with `replaces: computer.generation`),
 * `rate_limited` (429, too many requests from the same IP; also applies to GET list).
 */
export const environmentLinkErrorSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ error: z.ZodLiteral<"quota_reached">; quota: z.ZodNumber }>,
    z.ZodObject<{
      error: z.ZodLiteral<"computer_active">;
      computer: typeof activeComputerSchema;
    }>,
    z.ZodObject<{
      error: z.ZodLiteral<"environment_taken">;
      reason: z.ZodOptional<typeof environmentTakenReasonSchema>;
    }>,
    z.ZodObject<{
      error: z.ZodEnum<{
        session_required: "session_required";
        credential_forbidden: "credential_forbidden";
        invalid_request: "invalid_request";
        invalid_proof: "invalid_proof";
        rate_limited: "rate_limited";
        link_changed: "link_changed";
        link_precondition_required: "link_precondition_required";
        unlink_pending: "unlink_pending";
        link_pending: "link_pending";
      }>;
    }>,
  ],
  "error"
> = z.discriminatedUnion("error", [
  z.object({ error: z.literal("quota_reached"), quota: z.number().int().nonnegative() }),
  z.object({ error: z.literal("computer_active"), computer: activeComputerSchema }),
  z.object({
    error: z.literal("environment_taken"),
    reason: environmentTakenReasonSchema.optional(),
  }),
  z.object({
    error: z.enum([
      "session_required",
      "credential_forbidden",
      "invalid_request",
      "invalid_proof",
      "rate_limited",
      "link_changed",
      "link_precondition_required",
      "unlink_pending",
      "link_pending",
    ]),
  }),
]);
export type EnvironmentLinkError = z.infer<typeof environmentLinkErrorSchema>;
