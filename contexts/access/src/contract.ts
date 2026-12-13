import { z } from "zod";

import { deviceKindSchema, deviceLabelSchema, proofSchema, token } from "./contract/proof.ts";

// Wire shapes for Access: proof-of-possession (contract/proof.ts), grant redemption, TrustedDevices
// and AccessPolicy, approval requests, verification codes (contract/verification.ts), and QR
// add-device tickets (contract/add-device.ts).

export {
  challengeRequestSchema,
  challengeResponseSchema,
  deviceKindSchema,
  deviceLabelSchema,
  proofMessage,
  proofSchema,
  token,
  purposeSchema,
  type ChallengeRequest,
  type DeviceKind,
  type DeviceLabel,
  type DeviceProof,
  type ProofPurpose,
} from "./contract/proof.ts";
export {
  APPROVAL_LIFETIME_MS,
  formatVerificationCode,
  grantCommitmentMessage,
  verificationCodeMessage,
} from "./contract/verification.ts";
export * from "./contract/add-device.ts";

/**
 * `/api/grant`: a device presents a Service-signed BootstrapGrant inside the E2EE tunnel, along with
 * a `grant`-purpose proof-of-possession, the revealed commitment `nonce`, and an optional device name
 * and kind (`device`). Returns 200 `{ trusted: true }` and issues an AccessSession on success; 403
 * `invalid_grant` if invalid, reused, for another Environment, or unbound to this device; 403
 * `device_revoked` if revoked locally; 503 `service_unavailable` if the linked Service's JWKS cannot be fetched.
 */
export const grantRedemptionSchema: z.ZodObject<{
  challenge: z.ZodString;
  key: z.ZodObject<{
    kty: z.ZodLiteral<"EC">;
    crv: z.ZodLiteral<"P-256">;
    x: z.ZodString;
    y: z.ZodString;
  }>;
  signature: z.ZodString;
  grant: z.ZodString;
  nonce: z.ZodString;
  device: z.ZodOptional<typeof deviceLabelSchema>;
}> = proofSchema.extend({
  grant: z.string().max(4096),
  nonce: token,
  device: deviceLabelSchema.optional(),
});
export type GrantRedemption = z.infer<typeof grantRedemptionSchema>;
export type GrantRejection = "invalid_grant" | "device_revoked" | "service_unavailable";
export const CHANNEL_ENROLLMENT_INTENT = "access.enroll";
export const channelEnrollmentIntentSchema: z.ZodObject<{ commitment: z.ZodString }> =
  z.strictObject({ commitment: token });
export const channelGrantSchema: z.ZodObject<
  { grant: z.ZodString; nonce: z.ZodString; device: z.ZodOptional<typeof deviceLabelSchema> },
  z.core.$strict
> = grantRedemptionSchema.pick({ grant: true, nonce: true, device: true }).strict();
export type ChannelGrant = z.infer<typeof channelGrantSchema>;
const deviceIdSchema = z.string().regex(/^[a-f0-9]{64}$/);
/** How a device became trusted: via an Account-issued grant (trusted directly or approved), or by scanning an AddDeviceTicket QR code on the Computer. */
export const deviceAdditionSchema: z.ZodEnum<{ account: "account"; ticket: "ticket" }> = z.enum([
  "account",
  "ticket",
]);
export type DeviceAddition = z.infer<typeof deviceAdditionSchema>;

/**
 * A TrustedDevice in the device list. Name, kind, and addedAt may be null on legacy database
 * entries. `confirmed` false means auto-trusted via Account and awaiting "This was me" on the
 * Environment or a TrustedDevice ("New device connected"). `online` indicates an open Terminal stream
 * or layout request; `lastActiveAt` is a millisecond timestamp.
 */
export const trustedDeviceSchema: z.ZodObject<{
  id: z.ZodString;
  name: z.ZodNullable<z.ZodString>;
  kind: z.ZodNullable<typeof deviceKindSchema>;
  addedVia: typeof deviceAdditionSchema;
  addedAt: z.ZodNullable<z.ZodNumber>;
  lastActiveAt: z.ZodNullable<z.ZodNumber>;
  online: z.ZodBoolean;
  confirmed: z.ZodBoolean;
}> = z.object({
  id: deviceIdSchema,
  name: z.string().nullable(),
  kind: deviceKindSchema.nullable(),
  addedVia: deviceAdditionSchema,
  addedAt: z.number().int().nullable(),
  lastActiveAt: z.number().int().nullable(),
  online: z.boolean(),
  confirmed: z.boolean(),
});
export type TrustedDevice = z.infer<typeof trustedDeviceSchema>;

/**
 * AccessPolicy: new-device policy for an Environment. `trust` lets new devices with an Account-signed
 * grant become trusted immediately ("New device connected"); `approve` ("New devices require approval")
 * puts new devices into PendingApproval until approved locally or by a TrustedDevice after matching
 * verification codes. Stored only on the Environment and editable only locally (`sigo devices approval`)
 * or from a TrustedDevice (`/api/policy`).
 */
export const accessPolicySchema: z.ZodEnum<{ trust: "trust"; approve: "approve" }> = z.enum([
  "trust",
  "approve",
]);
export type AccessPolicy = z.infer<typeof accessPolicySchema>;

/** New device awaiting approval: self-reported name and kind, Environment-computed `code`, and `expiresAt` millisecond timestamp. */
export const pendingApprovalSchema: z.ZodObject<{
  deviceId: z.ZodString;
  name: z.ZodNullable<z.ZodString>;
  kind: z.ZodNullable<typeof deviceKindSchema>;
  code: z.ZodString;
  expiresAt: z.ZodNumber;
}> = z.object({
  deviceId: deviceIdSchema,
  name: z.string().nullable(),
  kind: deviceKindSchema.nullable(),
  code: z.string().regex(/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/),
  expiresAt: z.number().int(),
});
export type PendingApproval = z.infer<typeof pendingApprovalSchema>;

/**
 * `/api/devices`: devices allowed to access this Computer in connection order; `currentDeviceId` is
 * the requesting device. Includes AccessPolicy and unexpired approval requests so TrustedDevices can
 * show the toggle and "X requests access".
 */
export const trustedDevicesSchema: z.ZodObject<{
  currentDeviceId: z.ZodString;
  devices: z.ZodArray<typeof trustedDeviceSchema>;
  policy: typeof accessPolicySchema;
  approvals: z.ZodArray<typeof pendingApprovalSchema>;
}> = z.object({
  currentDeviceId: deviceIdSchema,
  devices: z.array(trustedDeviceSchema),
  policy: accessPolicySchema,
  approvals: z.array(pendingApprovalSchema),
});
export type TrustedDevices = z.infer<typeof trustedDevicesSchema>;
export const revokeDeviceSchema: z.ZodObject<{
  challenge: z.ZodString;
  key: z.ZodObject<{
    kty: z.ZodLiteral<"EC">;
    crv: z.ZodLiteral<"P-256">;
    x: z.ZodString;
    y: z.ZodString;
  }>;
  signature: z.ZodString;
  deviceId: z.ZodString;
}> = proofSchema.extend({
  deviceId: deviceIdSchema,
});
/** `/api/devices/confirm`: TrustedDevice confirms "This was me" for "New device connected"; same body shape as revoke (`confirm` purpose). */
export const confirmDeviceSchema: typeof revokeDeviceSchema = revokeDeviceSchema;

/** `/api/approvals/approve`, `/api/approvals/deny`: TrustedDevice approves or denies a request; same body shape as revoke. */
export const decideApprovalSchema: typeof revokeDeviceSchema = revokeDeviceSchema;

/** `/api/policy`: TrustedDevice updates AccessPolicy (`policy`-purpose proof-of-possession). */
export const changePolicySchema: z.ZodObject<{
  challenge: z.ZodString;
  key: z.ZodObject<{
    kty: z.ZodLiteral<"EC">;
    crv: z.ZodLiteral<"P-256">;
    x: z.ZodString;
    y: z.ZodString;
  }>;
  signature: z.ZodString;
  policy: typeof accessPolicySchema;
}> = proofSchema.extend({ policy: accessPolicySchema });

/**
 * `/api/grant` reply under "New devices require approval": 202, where the session token sent in the
 * encrypted response header is unusable until the approval transaction registers it as an AccessSession.
 */
export const grantPendingSchema: z.ZodObject<{
  pending: z.ZodObject<{ expiresAt: z.ZodNumber }>;
}> = z.object({ pending: z.object({ expiresAt: z.number().int() }) });

/** `/api/approval`: a device awaiting approval polls status using the token issued by `/api/grant`. */
export const approvalStatusSchema: z.ZodDiscriminatedUnion<
  [
    z.ZodObject<{ state: z.ZodLiteral<"pending">; expiresAt: z.ZodNumber }>,
    z.ZodObject<{ state: z.ZodLiteral<"approved"> }>,
    z.ZodObject<{ state: z.ZodLiteral<"denied"> }>,
    z.ZodObject<{ state: z.ZodLiteral<"expired"> }>,
  ],
  "state"
> = z.discriminatedUnion("state", [
  z.object({ state: z.literal("pending"), expiresAt: z.number().int() }),
  z.object({ state: z.literal("approved") }),
  z.object({ state: z.literal("denied") }),
  z.object({ state: z.literal("expired") }),
]);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

/**
 * Access endpoints for TrustedDevices and proof-bearing actions (arriving through the Relay tunnel).
 * Local owner calls always return 403 `device_only`: the Local owner uses the proof-free
 * {@link OWNER_ACCESS_PATHS} instead.
 */
export const DEVICE_ACCESS_PATHS: {
  readonly challenge: "/api/challenge";
  readonly grant: "/api/grant";
  readonly ticket: "/api/ticket";
  readonly approval: "/api/approval";
  readonly policy: "/api/policy";
  readonly approve: "/api/approvals/approve";
  readonly deny: "/api/approvals/deny";
  readonly connect: "/api/connect";
  readonly devices: "/api/devices";
  readonly confirm: "/api/devices/confirm";
  readonly revoke: "/api/devices/revoke";
  readonly logout: "/api/logout";
} = {
  challenge: "/api/challenge",
  grant: "/api/grant",
  ticket: "/api/ticket",
  approval: "/api/approval",
  policy: "/api/policy",
  approve: "/api/approvals/approve",
  deny: "/api/approvals/deny",
  connect: "/api/connect",
  devices: "/api/devices",
  confirm: "/api/devices/confirm",
  revoke: "/api/devices/revoke",
  logout: "/api/logout",
};

// ---- Local owner Access management (ADR-0014): devices, approvals, AccessPolicy, and "Add phone" tickets. ----
// The Local owner (desktop window, local browser) is already transport-authenticated, so requests
// carry no device proof; these endpoints are restricted to the Local owner and return 403 `owner_only`
// to TrustedDevices (which still use proof-bearing endpoints like `/api/devices` and `/api/policy`).
// Semantics match `sigo devices`: revoke deletes sessions and push registrations in one transaction,
// and approve shares the same transaction semantics as TrustedDevice approval.

/** Local owner Access endpoints. */
export const OWNER_ACCESS_PATHS: {
  readonly devices: "/api/access/devices";
  readonly confirm: "/api/access/devices/confirm";
  readonly revoke: "/api/access/devices/revoke";
  readonly restore: "/api/access/devices/restore";
  readonly approve: "/api/access/approvals/approve";
  readonly deny: "/api/access/approvals/deny";
  readonly policy: "/api/access/policy";
  readonly issueTicket: "/api/access/tickets/issue";
  readonly ticketStatus: "/api/access/tickets/status";
  readonly cancelTicket: "/api/access/tickets/cancel";
} = {
  devices: "/api/access/devices",
  confirm: "/api/access/devices/confirm",
  revoke: "/api/access/devices/revoke",
  restore: "/api/access/devices/restore",
  approve: "/api/access/approvals/approve",
  deny: "/api/access/approvals/deny",
  policy: "/api/access/policy",
  issueTicket: "/api/access/tickets/issue",
  ticketStatus: "/api/access/tickets/status",
  cancelTicket: "/api/access/tickets/cancel",
};

/** Common prefix for Local owner Access endpoints: TrustedDevices calling here over the tunnel always get `owner_only`. */
export const OWNER_ACCESS_PREFIX = "/api/access/";

/** Revoked or denied devices: Account-issued grants cannot re-join them unless the Local owner restores them. */
export const revokedDeviceSchema: z.ZodObject<{
  id: z.ZodString;
  revokedAt: z.ZodNumber;
}> = z.object({ id: deviceIdSchema, revokedAt: z.number().int() });
export type RevokedDevice = z.infer<typeof revokedDeviceSchema>;

/**
 * `/api/access/devices`: full device state visible locally on the Environment (matching `sigo devices`).
 * No "current device": the Local owner is not a TrustedDevice. `online` comes from open connections in Host daemon.
 */
export const ownerDevicesSchema: z.ZodObject<{
  policy: typeof accessPolicySchema;
  approvals: z.ZodArray<typeof pendingApprovalSchema>;
  devices: z.ZodArray<typeof trustedDeviceSchema>;
  revoked: z.ZodArray<typeof revokedDeviceSchema>;
}> = z.object({
  policy: accessPolicySchema,
  approvals: z.array(pendingApprovalSchema),
  devices: z.array(trustedDeviceSchema),
  revoked: z.array(revokedDeviceSchema),
});
export type OwnerDevices = z.infer<typeof ownerDevicesSchema>;

/**
 * Action on a device or approval request (confirm / revoke / restore / approve / deny).
 * Returns 404 (`unknown_device` / `unknown_request`) if missing or expired, or 200 `{ done: true }` on success.
 */
export const ownerDeviceActionSchema: z.ZodObject<{ deviceId: z.ZodString }> = z.object({
  deviceId: deviceIdSchema,
});

/** `/api/access/policy`: Local owner toggles "New devices require approval"; returns 200 `{ policy }`. */
export const ownerPolicySchema: z.ZodObject<{ policy: typeof accessPolicySchema }> = z.object({
  policy: accessPolicySchema,
});

export type OwnerDeviceAction = "approve" | "confirm" | "deny" | "restore" | "revoke";
export type OwnerDeviceCommand =
  | { action: "list" }
  | { action: "policy"; policy: AccessPolicy }
  | { action: "approve"; deviceId: string; approval: Pick<PendingApproval, "code" | "expiresAt"> }
  | { action: Exclude<OwnerDeviceAction, "approve">; deviceId: string };

export const ownerDeviceCommandSchema: z.ZodType<OwnerDeviceCommand> = z.discriminatedUnion(
  "action",
  [
    z.strictObject({ action: z.literal("list") }),
    z.strictObject({ action: z.literal("policy"), policy: accessPolicySchema }),
    z.strictObject({
      action: z.literal("approve"),
      deviceId: deviceIdSchema,
      approval: pendingApprovalSchema.pick({ code: true, expiresAt: true }).strict(),
    }),
    z.strictObject({
      action: z.enum(["confirm", "deny", "restore", "revoke"]),
      deviceId: deviceIdSchema,
    }),
  ],
);

export type OwnerDeviceResult =
  | { kind: "devices"; state: OwnerDevices }
  | { kind: "applied"; policy: AccessPolicy }
  | { kind: "missing" }
  | { kind: "approval_required"; requestId: string }
  | { kind: "error"; code: "caller_identity_unavailable" | "approval_unavailable" };

export const ownerDeviceResultSchema: z.ZodType<OwnerDeviceResult> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("devices"), state: ownerDevicesSchema }),
  z.strictObject({ kind: z.literal("applied"), policy: accessPolicySchema }),
  z.strictObject({ kind: z.literal("missing") }),
  z.strictObject({ kind: z.literal("approval_required"), requestId: z.uuid() }),
  z.strictObject({
    kind: z.literal("error"),
    code: z.enum(["caller_identity_unavailable", "approval_unavailable"]),
  }),
]);

export { matchDevicePrefix, MIN_DEVICE_PREFIX } from "./application/device-prefix.ts";

/**
 * `/api/access/tickets/issue`: AddDeviceTicket issued locally by the Environment, together with the
 * Environment identity embedded in the QR code (environmentId, Environment public key fingerprint)
 * and Computer name (used when the Account's "My computers" has no name for it).
 */
export const issuedTicketSchema: z.ZodObject<{
  ticket: z.ZodString;
  expiresAt: z.ZodNumber;
  environmentId: z.ZodString;
  fingerprint: z.ZodString;
  computer: z.ZodString;
}> = z.object({
  ticket: token,
  expiresAt: z.number().int(),
  environmentId: z.string(),
  fingerprint: token,
  computer: z.string().max(256),
});
export type IssuedTicket = z.infer<typeof issuedTicketSchema>;

/** Request body for `/api/access/tickets/status` and `/api/access/tickets/cancel`. */
export const ownerTicketSchema: z.ZodObject<{ ticket: z.ZodString }> = z.object({ ticket: token });

/** Local owner handoff supplied to the browser without sending it in the resource request. */
export const LOCAL_OWNER_FRAGMENT_PARAM = "local-owner";
