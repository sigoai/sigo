import { activeComputerSchema, environmentTakenReasonSchema } from "@sigo/relay/contract";
import { z } from "zod";

/**
 * Local owner links this Computer to an Account (same implementation as `sigo login`: obtains an Account session, registers an
 * EnvironmentLink with the Environment identity, then reconnects Relay). Linking with only `service` starts a device-code
 * flow (local page; replaces any in-progress round); passing `bearer` registers directly using the caller's existing Account session
 * (Desktop main process: PKCE login session) and completes in the response.
 * Open to Local owner only.
 */
export const accountLinkRequestSchema: z.ZodObject<{
  service: z.ZodString;
  bearer: z.ZodOptional<z.ZodString>;
  replaces: z.ZodOptional<z.ZodString>;
}> = z.object({
  service: z.string().max(2048),
  /** Caller's existing Account session token: Host daemon uses it once for registration without persisting or signing it out (session remains caller-owned). */
  bearer: z.string().min(1).max(4096).optional(),
  /** Generation of the link that the user agreed to replace, from `computer_active` or a duplicate in the list. */
  replaces: z.string().min(1).max(128).optional(),
});

/** Progress of an Account link round: awaiting confirmation, linked, or finished with a reason. */
export const accountLinkLoginStateSchema: z.ZodEnum<{
  pending: "pending";
  linked: "linked";
  denied: "denied";
  expired: "expired";
  quota_reached: "quota_reached";
  environment_taken: "environment_taken";
  computer_active: "computer_active";
  failed: "failed";
}> = z.enum([
  "pending",
  "linked",
  "denied",
  "expired",
  "quota_reached",
  "environment_taken",
  "computer_active",
  "failed",
]);
export type AccountLinkLoginState = z.infer<typeof accountLinkLoginStateSchema>;

export const accountLinkStatusSchema: z.ZodObject<{
  linked: z.ZodNullable<
    z.ZodObject<{
      service: z.ZodString;
      accountId: z.ZodString;
      accountName: z.ZodOptional<z.ZodString>;
    }>
  >;
  login: z.ZodNullable<
    z.ZodObject<{
      state: typeof accountLinkLoginStateSchema;
      service: z.ZodString;
      userCode: z.ZodNullable<z.ZodString>;
      verificationUri: z.ZodNullable<z.ZodString>;
      expiresAt: z.ZodNullable<z.ZodNumber>;
      quota: z.ZodOptional<z.ZodNumber>;
      reason: z.ZodOptional<typeof environmentTakenReasonSchema>;
      computer: z.ZodOptional<typeof activeComputerSchema>;
    }>
  >;
}> = z.object({
  /** Service and Account currently linked to this Computer; null if not linked or unlinked. */
  linked: z
    .object({
      service: z.string(),
      accountId: z.string(),
      accountName: z.string().optional(),
    })
    .nullable(),
  /** Most recent page-initiated link round in this run; null if none. Fields like userCode are only populated while `pending`. */
  login: z
    .object({
      state: accountLinkLoginStateSchema,
      service: z.string(),
      userCode: z.string().nullable(),
      verificationUri: z.string().nullable(),
      expiresAt: z.number().int().nullable(),
      /** Computer quota on the Account when `quota_reached`. */
      quota: z.number().int().nonnegative().optional(),
      /** Why the Computer could not link when `environment_taken`; absent when the Service did not say. */
      reason: environmentTakenReasonSchema.optional(),
      /** The running link in the way when `computer_active`: nothing changed until the caller sends its generation. */
      computer: activeComputerSchema.optional(),
    })
    .nullable(),
});
export type AccountLinkStatus = z.infer<typeof accountLinkStatusSchema>;

/** Longest Computer name the Environment identity keeps; longer hostnames are truncated. */
export const COMPUTER_NAME_MAX_LENGTH = 64;

/** Counts code points, so an emoji at the limit is kept or dropped whole. */
function firstCharacters(name: string): string {
  return Array.from(name).slice(0, COMPUTER_NAME_MAX_LENGTH).join("");
}

/** Normalizes a raw hostname into the Computer name shown in "My computers" (truncated, never empty). */
export function normalizeComputerName(rawHostname: string): string {
  return firstCharacters(rawHostname) || "Sigo";
}

/**
 * Computer name override (`SIGO_COMPUTER_NAME`, set by `pnpm dev:desktop --agent` per worktree): trimmed, single line without
 * control characters, capped at COMPUTER_NAME_MAX_LENGTH. Anything else is ignored in favour of the hostname.
 */
export const computerNameOverrideSchema: z.ZodPipe<z.ZodString, z.ZodTransform<string, string>> = z
  .string()
  .trim()
  .min(1)
  // oxlint-disable-next-line no-control-regex -- rejecting control characters is the point of this check
  .regex(/^[^\u0000-\u001f\u007f]+$/)
  .transform(firstCharacters);

/**
 * This Computer's Environment id and name (hostname shown in "My computers"). Local owner only:
 * Desktop main process uses this to tag the workbench page with the local Environment and highlight itself in "My computers",
 * rather than reading the Environment state directory directly (ADR-0014).
 */
export const localEnvironmentSchema: z.ZodObject<{ id: z.ZodString; name: z.ZodString }> = z.object(
  {
    id: z.string().min(1).max(128),
    name: z.string().max(256),
  },
);
export type LocalEnvironment = z.infer<typeof localEnvironmentSchema>;
