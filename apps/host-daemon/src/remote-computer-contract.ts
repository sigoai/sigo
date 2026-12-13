import {
  type DeviceProof,
  proofSchema,
  trustedDevicesSchema,
  type TrustedDevices,
} from "@sigo/access/contract";
import {
  environmentLinkGenerationSchema,
  environmentRenameSchema,
  isRelayId,
  readRelayOrigin,
} from "@sigo/relay/contract";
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
export const CLI_COMPUTER_STATUS_PATH = "/api/cli/computer/status";

export interface RemoteComputerLink {
  generation: string;
  source: { id: string; generation: string };
}

export const remoteComputerLinkSchema: z.ZodObject<
  {
    generation: typeof environmentLinkGenerationSchema;
    source: z.ZodObject<
      { id: z.ZodString; generation: typeof environmentLinkGenerationSchema },
      z.core.$strict
    >;
  },
  z.core.$strict
> = z.strictObject({
  generation: environmentLinkGenerationSchema,
  source: z.strictObject({
    id: z.string().refine(isRelayId),
    generation: environmentLinkGenerationSchema,
  }),
});

const channelRuntimeUpdate = remoteComputerLinkSchema.extend({
  admission: z.literal(1),
});

export const channelRuntimeUpdateSchema: z.ZodType<RemoteComputerLink & { admission: 1 }> =
  channelRuntimeUpdate;

export interface RemoteComputerRouting {
  service: string;
  id: string;
  generation: string;
  bearer: string;
}

export type RemoteComputerAction =
  | { action: "connect" | "devices" | "update" }
  | { action: "workbench"; operation: CliWorkbenchOperation }
  | { action: "rename"; name: string }
  | { action: "unlink" };

export type RemoteComputerCommand = RemoteComputerRouting & RemoteComputerAction;

export function isRemoteComputerWrite({ action }: RemoteComputerCommand): boolean {
  return action === "update" || action === "rename" || action === "unlink";
}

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

const remoteComputerSimpleAction = z.strictObject({
  action: z.enum(["connect", "devices", "update"]),
});
const remoteComputerWorkbenchAction = z.strictObject({
  action: z.literal("workbench"),
  operation: cliWorkbenchOperationSchema,
});

const remoteComputerRenameAction = z.strictObject({
  action: z.literal("rename"),
  name: environmentRenameSchema.shape.name,
});
const remoteComputerUnlinkAction = z.strictObject({ action: z.literal("unlink") });

export const remoteComputerActionSchema: z.ZodType<RemoteComputerAction> = z.discriminatedUnion(
  "action",
  [
    remoteComputerSimpleAction,
    remoteComputerWorkbenchAction,
    remoteComputerRenameAction,
    remoteComputerUnlinkAction,
  ],
);

export const remoteComputerCommandSchema: z.ZodType<RemoteComputerCommand> = z.discriminatedUnion(
  "action",
  [
    remoteComputerSimpleAction.extend(remoteComputerRoutingSchema.shape),
    remoteComputerWorkbenchAction.extend(remoteComputerRoutingSchema.shape),
    remoteComputerRenameAction.extend(remoteComputerRoutingSchema.shape),
    remoteComputerUnlinkAction.extend(remoteComputerRoutingSchema.shape),
  ],
);

interface RemoteRuntimeUpdateRequest extends DeviceProof {
  admission: 1;
  generation: string;
  source: { id: string; generation: string };
}

export const remoteRuntimeUpdateRequestSchema: z.ZodType<RemoteRuntimeUpdateRequest> =
  proofSchema.extend(channelRuntimeUpdate.shape);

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
  | "computer_version_unknown"
  | "unconfirmed"
  | "unlink_pending"
  | "failed";

export type RemoteComputerResult =
  | { kind: "connected"; version: string }
  | { kind: "pending"; code: string; expiresAt: number }
  | { kind: "devices"; state: TrustedDevices }
  | { kind: "workbench"; data: CliWorkbenchReply }
  | { kind: "update_started" }
  | { kind: "renamed" }
  | { kind: "unlinked" }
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
    z.strictObject({ kind: z.literal("renamed") }),
    z.strictObject({ kind: z.literal("unlinked") }),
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
        "computer_version_unknown",
        "unconfirmed",
        "unlink_pending",
        "failed",
      ]),
    }),
  ],
);
