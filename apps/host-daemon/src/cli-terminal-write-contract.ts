import { proofSchema } from "@sigo/access/contract";
import { environmentLinkGenerationSchema, isRelayId } from "@sigo/relay/contract";
import { terminalReferenceSchema, type TerminalReference } from "@sigo/terminals/contract";
import { z } from "zod";

import {
  remoteComputerResultSchema,
  remoteComputerRoutingSchema,
  type RemoteComputerRejection,
  type RemoteComputerRouting,
} from "./remote-computer-contract.ts";

export const CLI_TERMINAL_WRITE_FEATURE = "cli-terminal-write";
export const CLI_TERMINAL_WRITE_PATH = "/api/cli/terminal/write";
export const TERMINAL_WRITE_TIMEOUT_MS = 30_000;
export const TERMINAL_EXEC_OUTPUT_BYTES: number = 512 * 1024;
const maxOperationBytes = 3_000;
const utf8 = new TextEncoder();

export type TerminalWriteOperation =
  | { action: "send"; reference: TerminalReference; text: string }
  | { action: "exec"; reference: TerminalReference; argv: string[] };

export type TerminalWriteCall =
  | { scope: "owner"; operation: TerminalWriteOperation }
  | { scope: "remote"; target: RemoteComputerRouting; operation: TerminalWriteOperation };

const reference = terminalReferenceSchema.refine(({ address }) => !address.includes("/"));
const argument = z
  .string()
  .max(maxOperationBytes)
  .refine((value) => !value.includes("\0"));

export const terminalWriteOperationSchema: z.ZodType<TerminalWriteOperation> = z
  .discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("send"),
      reference,
      text: z.string().min(1).max(maxOperationBytes),
    }),
    z.strictObject({
      action: z.literal("exec"),
      reference,
      argv: z
        .array(argument)
        .min(1)
        .max(128)
        .refine((argv) => Boolean(argv[0])),
    }),
  ])
  .refine((operation) => utf8.encode(JSON.stringify(operation)).length <= maxOperationBytes);

export const terminalWriteCallSchema: z.ZodType<TerminalWriteCall> = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("owner"), operation: terminalWriteOperationSchema }),
  z.strictObject({
    scope: z.literal("remote"),
    target: remoteComputerRoutingSchema,
    operation: terminalWriteOperationSchema,
  }),
]);

type Link = { id: string; generation: string };

export const remoteTerminalWriteSchema: z.ZodType<
  z.infer<typeof proofSchema> & {
    generation: string;
    source: Link;
    operation: TerminalWriteOperation;
  }
> = z.strictObject({
  ...proofSchema.shape,
  generation: environmentLinkGenerationSchema,
  source: z.strictObject({
    id: z.string().refine(isRelayId),
    generation: environmentLinkGenerationSchema,
  }),
  operation: terminalWriteOperationSchema,
});

const terminalErrors = [
  "terminal_unavailable",
  "core_unavailable",
  "unsupported",
  "control_conflict",
  "outcome_unknown",
  "exec_failed",
] as const;

export type TerminalWriteError = (typeof terminalErrors)[number];
export type TerminalWriteExecution =
  | { kind: "sent" }
  | {
      kind: "executed";
      stdout: string;
      stderr: string;
      exitCode: number | null;
      timedOut: boolean;
      truncated: boolean;
    }
  | { kind: "terminal_error"; code: TerminalWriteError };

export type TerminalWriteResult =
  | TerminalWriteExecution
  | RemoteComputerRejection
  | { kind: "approval_required"; requestId: string }
  | { kind: "error"; code: "caller_identity_unavailable" };

const output = z.base64().max(4 * Math.ceil(TERMINAL_EXEC_OUTPUT_BYTES / 3));

export const terminalWriteResultSchema: z.ZodType<TerminalWriteResult> = z.union([
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("sent") }),
    z.strictObject({
      kind: z.literal("executed"),
      stdout: output,
      stderr: output,
      exitCode: z.number().int().min(0).max(255).nullable(),
      timedOut: z.boolean(),
      truncated: z.boolean(),
    }),
    z.strictObject({ kind: z.literal("terminal_error"), code: z.enum(terminalErrors) }),
    z.strictObject({ kind: z.literal("approval_required"), requestId: z.uuid() }),
    z.strictObject({ kind: z.literal("error"), code: z.literal("caller_identity_unavailable") }),
  ]),
  remoteComputerResultSchema.transform((result, context) => {
    if (result.kind === "pending" || result.kind === "error") return result;
    context.issues.push({
      code: "custom",
      input: result,
      message: "Invalid Terminal write reply.",
    });
    return z.NEVER;
  }),
]);
