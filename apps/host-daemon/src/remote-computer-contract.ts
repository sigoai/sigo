import {
  type DeviceProof,
  proofSchema,
  trustedDevicesSchema,
  type TrustedDevices,
} from "@sigo/access/contract";
import { environmentLinkGenerationSchema, isRelayId, readRelayOrigin } from "@sigo/relay/contract";
import { z } from "zod";

import {
  cliWorkbenchOperationSchema,
  cliWorkbenchReplySchema,
  type CliWorkbenchOperation,
  type CliWorkbenchReply,
} from "./cli-workbench-contract.ts";

export const REMOTE_COMPUTER_FEATURE = "remote-computer";
export const REMOTE_RUNTIME_UPDATE_FEATURE = "remote-runtime-update";
export const REMOTE_RUNTIME_UPDATE_PATH = "/api/runtime/update";

export interface RemoteComputerRouting {
  service: string;
  id: string;
  generation: string;
  bearer: string;
}

export type RemoteComputerAction =
  | { action: "connect" | "devices" | "update" }
  | { action: "workbench"; operation: CliWorkbenchOperation };

export type RemoteComputerCommand = RemoteComputerRouting & RemoteComputerAction;

export const remoteComputerRoutingSchema: z.ZodObject<{
  service: z.ZodString;
  id: z.ZodString;
  generation: z.ZodString;
  bearer: z.ZodString;
}> = z.strictObject({
  service: z
    .string()
    .max(512)
    .refine((value) => readRelayOrigin(value)?.origin === value),
  id: z.string().refine(isRelayId),
  generation: environmentLinkGenerationSchema,
  bearer: z
    .string()
    .min(1)
    .max(2048)
    .regex(/^[\x21-\x7e]+$/),
});

export const remoteComputerCommandSchema: z.ZodType<RemoteComputerCommand> = z.discriminatedUnion(
  "action",
  [
    remoteComputerRoutingSchema.extend({ action: z.enum(["connect", "devices", "update"]) }),
    remoteComputerRoutingSchema.extend({
      action: z.literal("workbench"),
      operation: cliWorkbenchOperationSchema,
    }),
  ],
);

interface RemoteRuntimeUpdateRequest extends DeviceProof {
  generation: string;
  source: { id: string; generation: string };
}

export const remoteRuntimeUpdateRequestSchema: z.ZodType<RemoteRuntimeUpdateRequest> =
  proofSchema.extend({
    generation: environmentLinkGenerationSchema,
    source: z.object({
      id: z.string().refine(isRelayId),
      generation: environmentLinkGenerationSchema,
    }),
  });

export type RemoteComputerError =
  | "account_mismatch"
  | "sign_in_required"
  | "link_changed"
  | "computer_offline"
  | "device_revoked"
  | "remote_write_disabled"
  | "caller_identity_unavailable"
  | "approval_unavailable"
  | "update_client"
  | "update_daemon"
  | "update_unavailable"
  | "unconfirmed"
  | "failed";

export type RemoteComputerResult =
  | { kind: "connected"; version: string }
  | { kind: "pending"; code: string; expiresAt: number }
  | { kind: "devices"; state: TrustedDevices }
  | { kind: "workbench"; data: CliWorkbenchReply }
  | { kind: "update_started" }
  | { kind: "approval_required"; requestId: string }
  | { kind: "error"; code: RemoteComputerError };

export type RemoteComputerRejection = Extract<
  RemoteComputerResult,
  { kind: "error" | "pending" | "approval_required" }
>;

export const remoteComputerResultSchema: z.ZodType<RemoteComputerResult> = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal("connected"), version: z.string().max(80) }),
    z.strictObject({
      kind: z.literal("pending"),
      code: z.string().max(16),
      expiresAt: z.number().int(),
    }),
    z.strictObject({ kind: z.literal("devices"), state: trustedDevicesSchema }),
    z.strictObject({ kind: z.literal("workbench"), data: cliWorkbenchReplySchema }),
    z.strictObject({ kind: z.literal("update_started") }),
    z.strictObject({ kind: z.literal("approval_required"), requestId: z.uuid() }),
    z.strictObject({
      kind: z.literal("error"),
      code: z.enum([
        "account_mismatch",
        "sign_in_required",
        "link_changed",
        "computer_offline",
        "device_revoked",
        "remote_write_disabled",
        "caller_identity_unavailable",
        "approval_unavailable",
        "update_client",
        "update_daemon",
        "update_unavailable",
        "unconfirmed",
        "failed",
      ]),
    }),
  ],
);
