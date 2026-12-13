import { hostDaemonHolderSchema } from "@sigo/environment/contract";
import type { NativeApplicationProcedure } from "@sigo/host-daemon/protocol-client";
import { z } from "zod";

export const apiProcedureSchema = z.enum({
  status: "status",
  diagnostics: "diagnostics",
  ownerWorkbench: "ownerWorkbench",
  ownerDevice: "ownerDevice",
  remoteComputer: "remoteComputer",
  agentCommand: "agentCommand",
  terminalWrite: "terminalWrite",
} satisfies { [Procedure in NativeApplicationProcedure]: Procedure });

export const envelope = { schemaVersion: z.literal(1) };

export const accountSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  email: z.string(),
});

export const hostStatusFields = {
  holder: hostDaemonHolderSchema.nullable(),
  link: z.enum(["not_linked", "linked", "unlinked", "unknown"]),
  service: z.url().nullable(),
  trustedDevices: z.number().int().nonnegative(),
};

export const cliErrorSchema = z.strictObject({
  code: z.enum([
    "failed",
    "usage",
    "sign_in_required",
    "account_mismatch",
    "computer_offline",
    "approval_required",
    "remote_write_disabled",
    "document_conflict",
    "wait_timeout",
    "cloud_wake_failed",
  ]),
  message: z.string(),
  next: z.string(),
  requestId: z.string().optional(),
});

export const workbenchIssueSchema = z.strictObject({
  computerId: z.string().nullable(),
  computerName: z.string().nullable(),
  targetId: z.string().nullable(),
  error: cliErrorSchema,
});

const doctorCheck = {
  id: z.enum([
    "daemon_registration",
    "daemon",
    "core",
    "relay",
    "account",
    "link",
    "permissions",
    "version",
    "linger",
    "runtime",
    "startup",
  ]),
  code: z.string(),
  message: z.string(),
};

export const doctorCheckSchema = z.discriminatedUnion("status", [
  z.strictObject({ ...doctorCheck, status: z.literal("pass") }),
  z.strictObject({ ...doctorCheck, status: z.literal("fail"), next: z.string() }),
  z.strictObject({ ...doctorCheck, status: z.literal("skip"), next: z.string() }),
]);
export type DoctorCheck = z.infer<typeof doctorCheckSchema>;

export const computerSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  local: z.boolean(),
  online: z.boolean(),
  latencyMs: z.number().int().nonnegative().nullable(),
  linkedAt: z.iso.datetime(),
  lastSeenAt: z.iso.datetime().nullable(),
});
