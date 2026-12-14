import { terminalReferenceSchema, type TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

import {
  remoteComputerRoutingSchema,
  type RemoteComputerError,
  type RemoteComputerRejection,
  type RemoteComputerRouting,
} from "./remote-computer-contract.ts";

export const CLI_TERMINAL_ATTACH_FEATURE = "cli-terminal-attach";
export const CLI_TERMINAL_ATTACH_WRITE_FEATURE = "cli-terminal-attach-write";
export const CLI_TERMINAL_RELAY_PATH = "/api/cli/terminal/records";
export const CLI_TERMINAL_MOUNT_ID = 1;

export type TerminalAttachCall =
  | { scope: "owner"; clientId: string; reference: TerminalReference }
  | { scope: "remote"; reference: TerminalReference; target: RemoteComputerRouting };

export const terminalAttachCallSchema: z.ZodType<TerminalAttachCall> = z
  .discriminatedUnion("scope", [
    z.strictObject({
      scope: z.literal("owner"),
      clientId: z.uuid(),
      reference: terminalReferenceSchema,
    }),
    z.strictObject({
      scope: z.literal("remote"),
      reference: terminalReferenceSchema,
      target: remoteComputerRoutingSchema,
    }),
  ])
  .refine((call) => call.scope === "owner" || call.target.id === call.reference.environmentId);

export type TerminalAttachStatus =
  | RemoteComputerRejection
  | { kind: "error"; code: TerminalAttachError }
  | { kind: "approval_required"; requestId: string };

export type TerminalAttachError =
  | "invalid_request"
  | "caller_identity_unavailable"
  | "approval_unavailable";

export const terminalAttachStatusSchema: z.ZodType<TerminalAttachStatus> = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({
      kind: z.literal("error"),
      code: z.enum([
        "account_mismatch",
        "sign_in_required",
        "link_changed",
        "computer_offline",
        "device_revoked",
        "remote_write_disabled",
        "update_client",
        "update_daemon",
        "update_unavailable",
        "computer_version_unknown",
        "unconfirmed",
        "failed",
        "invalid_request",
        "caller_identity_unavailable",
        "approval_unavailable",
      ] satisfies (RemoteComputerError | TerminalAttachError)[]),
    }),
    z.strictObject({
      kind: z.literal("pending"),
      code: z.string().max(16),
      expiresAt: z.number().int(),
    }),
    z.strictObject({ kind: z.literal("approval_required"), requestId: z.string().min(1).max(160) }),
  ],
);
