import { z } from "zod";

// Wire shapes for device proof-of-possession: challenge, purpose, device public key and signature, plus self-reported device name and kind.

export const token: z.ZodString = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const challengeResponseSchema: z.ZodObject<{
  challenge: z.ZodString;
}> = z.object({ challenge: token });

export const purposeSchema: z.ZodEnum<{
  grant: "grant";
  connect: "connect";
  directory: "directory";
  observe: "observe";
  inbox: "inbox";
  "operation-approval": "operation-approval";
  bots: "bots";
  "push-register": "push-register";
  "layout-read": "layout-read";
  "layout-edit": "layout-edit";
  "runtime-update": "runtime-update";
  "cli-agent-read": "cli-agent-read";
  "cli-agent-write": "cli-agent-write";
  "cli-terminal-write": "cli-terminal-write";
  devices: "devices";
  confirm: "confirm";
  revoke: "revoke";
  policy: "policy";
  approve: "approve";
  deny: "deny";
  ticket: "ticket";
}> = z.enum([
  "grant",
  "connect",
  "directory",
  "observe",
  "inbox",
  "operation-approval",
  "bots",
  "push-register",
  "layout-read",
  "layout-edit",
  "runtime-update",
  "cli-agent-read",
  "cli-agent-write",
  "cli-terminal-write",
  "devices",
  "confirm",
  "revoke",
  "policy",
  "approve",
  "deny",
  "ticket",
]);
export type ProofPurpose = z.infer<typeof purposeSchema>;

/**
 * `/api/challenge` request body. The `grant` purpose must carry a device `commitment` (see
 * `grantCommitmentMessage`): after pinning the Environment public key, the device generates a nonce
 * and submits its commitment before the Environment issues a challenge; the nonce and device key
 * revealed on redemption must match the commitment so a MITM cannot swap them after seeing the
 * challenge to force a matching verification code.
 */
export const challengeRequestSchema: z.ZodUnion<
  [
    z.ZodObject<{ purpose: z.ZodLiteral<"grant">; commitment: z.ZodString }>,
    z.ZodObject<{ purpose: z.ZodEnum<{ [P in Exclude<ProofPurpose, "grant">]: P }> }>,
  ]
> = z.union([
  z.object({ purpose: z.literal("grant"), commitment: token }),
  z.object({ purpose: purposeSchema.exclude(["grant"]) }),
]);
export type ChallengeRequest = z.infer<typeof challengeRequestSchema>;

export const proofSchema: z.ZodObject<{
  challenge: z.ZodString;
  key: z.ZodObject<{
    kty: z.ZodLiteral<"EC">;
    crv: z.ZodLiteral<"P-256">;
    x: z.ZodString;
    y: z.ZodString;
  }>;
  signature: z.ZodString;
}> = z.object({
  challenge: token,
  key: z.object({
    kty: z.literal("EC"),
    crv: z.literal("P-256"),
    x: token,
    y: token,
  }),
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type DeviceProof = z.infer<typeof proofSchema>;
/** Device kind: determines the icon and "Phone / Tablet / Computer / Browser" label in the list. */
export const deviceKindSchema: z.ZodEnum<{
  phone: "phone";
  tablet: "tablet";
  computer: "computer";
  browser: "browser";
}> = z.enum(["phone", "tablet", "computer", "browser"]);
export type DeviceKind = z.infer<typeof deviceKindSchema>;

/** Self-reported device name and kind, used only for identification in the device list and "New device connected", not for trust decisions. */
export const deviceLabelSchema: z.ZodObject<{
  name: z.ZodString;
  kind: z.ZodEnum<{
    phone: "phone";
    tablet: "tablet";
    computer: "computer";
    browser: "browser";
  }>;
}> = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  kind: deviceKindSchema,
});
export type DeviceLabel = z.infer<typeof deviceLabelSchema>;

export function proofMessage(purpose: ProofPurpose, challenge: string): string {
  return `Sigo device proof v1\n${purpose}\n${challenge}`;
}
