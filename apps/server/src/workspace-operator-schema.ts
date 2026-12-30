import { z } from "zod";

export const segment = z.string().regex(/^[\w-]{1,128}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const scope = z.strictObject({
  environment: segment,
  workspaceId: segment,
  incidentId: z.uuid(),
  operationId: z.uuid(),
  operator: segment,
  issuedAt: z.int().positive(),
  expiresAt: z.int().positive(),
  pointId: z.uuid(),
});
const migration = scope.omit({ pointId: true });
const approved = scope.extend({
  approver: segment,
  pointDigest: hash,
  diffDigest: hash,
  bindingId: z.string().regex(/^[\w~-]{1,180}$/),
  recoveryGeneration: z.int().positive(),
  grantHash: hash,
});
export const verifiedBaseline = migration.extend({
  action: z.literal("verified-baseline"),
  approver: segment,
  grantDigest: hash,
  candidate: z.string().regex(/^[a-f0-9]{40}$/u),
  exportDigest: hash,
});
export const statementSchema = z.discriminatedUnion("action", [
  migration.extend({ action: z.literal("proposal") }),
  migration.extend({ action: z.literal("baseline"), approver: segment, grantDigest: hash }),
  verifiedBaseline,
  scope.extend({ action: z.literal("status") }),
  approved.extend({ action: z.literal("file"), key: z.string().min(1) }),
  approved.extend({
    action: z.literal("view"),
    table: z.string().regex(/^[a-z][a-z0-9_]*$/),
    offset: z.int().nonnegative(),
    roomId: z.string().optional(),
  }),
  approved.extend({
    action: z.enum(["switch", "undo", "reselect"]),
    cutDigest: hash.optional(),
    acceptSourceLoss: z.literal(true).optional(),
    supersedes: z.uuid().optional(),
    step: z.enum(["freeze", "seal", "preserve", "build", "switch", "open"]),
  }),
]);
export type Statement = z.infer<typeof statementSchema>;
export type Change = Extract<Statement, { action: "switch" | "undo" | "reselect" }>;
export const envelope = z.strictObject({
  statement: z.string().max(4096),
  signature: z.base64(),
  approval: z.base64().optional(),
});
export const identity = z.union([
  z.strictObject({ role: z.enum(["operator", "approver"]), publicKey: z.base64url() }),
  z.strictObject({
    role: z.literal("baseline-verifier"),
    publicKey: z.base64url(),
    statementDigest: hash,
  }),
]);

export function checkScope(s: Statement, environment: string, now: number) {
  if (
    s.environment !== environment ||
    s.issuedAt > now ||
    s.expiresAt <= now ||
    s.expiresAt - s.issuedAt > 600000
  )
    throw new Error("Invalid scope");
}
