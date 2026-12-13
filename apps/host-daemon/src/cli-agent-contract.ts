import { proofSchema } from "@sigo/access/contract";
import {
  inboxEntryIdentitySchema,
  inboxEntrySchema,
  inboxReplyResultSchema,
  inboxRequestSchema,
  quickReplyInputSchema,
  terminalReferenceSchema,
  type InboxEntry,
  type InboxEntryIdentity,
  type InboxReplyResult,
  type InboxRequest,
  type QuickReplyInput,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { z } from "zod";

import {
  remoteComputerResultSchema,
  remoteComputerLinkSchema,
  remoteComputerRoutingSchema,
  type RemoteComputerLink,
  type RemoteComputerRejection,
  type RemoteComputerRouting,
} from "./remote-computer-contract.ts";

export const CLI_AGENT_FEATURE = "cli-agent";
export const CLI_AGENT_READ_PATH = "/api/cli/agent/read";
export const REMOTE_AGENT_ADMISSION_FEATURE = "cli-agent-operation-approval";
export const CLI_AGENT_WRITE_PATH = "/api/cli/agent/write";
export const MAX_AGENT_WAIT_MS: number = 60 * 60 * 1000;
export const AGENT_REQUEST_TIMEOUT_MS = 25_000;
export const MAX_AGENT_RECORD_BYTES: number = 512 * 1024;

interface AgentIdentity {
  reference: TerminalReference;
  createdAt: number | null;
}

type AgentRead = { action: "list" } | { action: "wait"; agent: AgentIdentity; timeoutMs: number };

type AgentWrite =
  | { action: "reply"; request: InboxRequest; input: QuickReplyInput }
  | { action: "stop"; agent: InboxEntryIdentity };

export type CliAgentEntry = InboxEntry;
export type AgentOperation = AgentRead | AgentWrite;
export type AgentCall =
  | { scope: "owner"; operation: AgentOperation }
  | { scope: "remote"; target: RemoteComputerRouting; operation: AgentOperation };

const list = z.strictObject({ action: z.literal("list") });
const wait = z.strictObject({
  action: z.literal("wait"),
  agent: z.strictObject({
    reference: terminalReferenceSchema,
    createdAt: z.number().int().nonnegative().nullable(),
  }),
  timeoutMs: z.number().int().positive().max(MAX_AGENT_WAIT_MS),
});
const reply = z.strictObject({
  action: z.literal("reply"),
  request: inboxRequestSchema,
  input: quickReplyInputSchema,
});
const stop = z.strictObject({ action: z.literal("stop"), agent: inboxEntryIdentitySchema });
export const agentOperationSchema: z.ZodType<AgentOperation> = z.discriminatedUnion("action", [
  list,
  wait,
  reply,
  stop,
]);

export const agentCallSchema: z.ZodType<AgentCall> = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("owner"), operation: agentOperationSchema }),
  z.strictObject({
    scope: z.literal("remote"),
    target: remoteComputerRoutingSchema,
    operation: agentOperationSchema,
  }),
]);

interface LinkIdentity {
  id: string;
  generation: string;
}

interface RemoteAgentRequest extends z.infer<typeof proofSchema> {
  generation: string;
  source: LinkIdentity;
}

const channelAgentRead = remoteComputerLinkSchema.extend({
  operation: z.discriminatedUnion("action", [list, wait]),
});
const channelAgentWrite = remoteComputerLinkSchema.extend({
  operation: z.discriminatedUnion("action", [reply, stop]),
  admission: z.literal(1),
});

export const channelAgentReadSchema: z.ZodType<RemoteComputerLink & { operation: AgentRead }> =
  channelAgentRead;
export const channelAgentWriteSchema: z.ZodType<
  RemoteComputerLink & { operation: AgentWrite; admission: 1 }
> = channelAgentWrite;

export const remoteAgentReadSchema: z.ZodType<RemoteAgentRequest & { operation: AgentRead }> =
  channelAgentRead.extend(proofSchema.shape);

export const remoteAgentWriteSchema: z.ZodType<
  RemoteAgentRequest & { operation: AgentWrite; admission: 1 }
> = channelAgentWrite.extend(proofSchema.shape);

export function isAgentWrite(operation: AgentOperation): operation is AgentWrite {
  return operation.action === "reply" || operation.action === "stop";
}

const agentErrorCodes = [
  "core_unavailable",
  "agent_gone",
  "agent_changed",
  "not_stopped",
  "outcome_unknown",
  "wait_timeout",
] as const;

export type AgentRecord =
  | { kind: "agent"; entry: InboxEntry }
  | { kind: "listed" }
  | { kind: "done"; entry: InboxEntry }
  | { kind: "reply"; result: InboxReplyResult }
  | { kind: "stopped" }
  | { kind: "agent_error"; code: (typeof agentErrorCodes)[number] }
  | RemoteComputerRejection;

export const agentRecordSchema: z.ZodType<AgentRecord> = z.union([
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("agent"), entry: inboxEntrySchema }),
    z.strictObject({ kind: z.literal("listed") }),
    z.strictObject({ kind: z.literal("done"), entry: inboxEntrySchema }),
    z.strictObject({ kind: z.literal("reply"), result: inboxReplyResultSchema }),
    z.strictObject({ kind: z.literal("stopped") }),
    z.strictObject({ kind: z.literal("agent_error"), code: z.enum(agentErrorCodes) }),
  ]),
  remoteComputerResultSchema.transform((result, context) => {
    if (result.kind === "pending" || result.kind === "error" || result.kind === "approval_required")
      return result;
    context.issues.push({ code: "custom", input: result, message: "Invalid Agent record." });
    return z.NEVER;
  }),
]);

export { inboxRequestSchema as agentRequestSchema, quickReplyInputSchema as agentReplyInputSchema };

export function agentCallTimeout(call: AgentCall): number {
  return (
    AGENT_REQUEST_TIMEOUT_MS + (call.operation.action === "wait" ? call.operation.timeoutMs : 0)
  );
}
