import { accessSessionCookie } from "@sigo/access/server";
import { MAX_RELAY_REQUEST_BODY } from "@sigo/relay/contract";
import type { InboxRequest, TerminalReference } from "@sigo/terminals/contract";

import type { AccessAuthority } from "./access-authority.ts";
import type { ChannelCaller } from "./api-context.ts";
import {
  channelAgentReadSchema,
  channelAgentWriteSchema,
  CLI_AGENT_FEATURE,
  CLI_AGENT_WRITE_PATH,
  isAgentWrite,
  remoteAgentReadSchema,
  remoteAgentWriteSchema,
  type AgentCall,
  type AgentRecord,
} from "./cli-agent-contract.ts";
import { writeAgentRecords } from "./cli-agent-stream.ts";
import type { ServeAgent } from "./cli-agent.ts";
import { onApiClose, readJson, reject, type ApiRequest, type ApiResponse } from "./http-io.ts";
import type { NativeCaller } from "./native-caller.ts";
import type { OperationApprovals } from "./operation-approvals.ts";
import {
  checkRemoteComputerLink,
  encodeComputerKey,
  type RemoteLinkOptions,
} from "./remote-computer-access.ts";
import { RemoteComputerFailure } from "./remote-computer-peer.ts";
import type { createRemoteComputers } from "./remote-computer.ts";

export type AgentProcedure = (
  call: AgentCall,
  signal: AbortSignal,
  caller: NativeCaller,
) => AsyncGenerator<AgentRecord>;

async function* single(record: AgentRecord): AsyncGenerator<AgentRecord> {
  yield record;
}

async function writeReceipt(records: AsyncIterable<AgentRecord>): Promise<AgentRecord> {
  for await (const record of records) return record;
  return { kind: "agent_error", code: "outcome_unknown" };
}

export function cliAgentProcedure(
  serve: ServeAgent,
  remote: ReturnType<typeof createRemoteComputers>,
  {
    approvals,
    allowWrites,
    needsMachineAdmission,
  }: {
    approvals: OperationApprovals;
    allowWrites: boolean;
    needsMachineAdmission: (reference: TerminalReference, signal: AbortSignal) => Promise<boolean>;
  },
): AgentProcedure {
  return async function* handle(call, signal, caller) {
    const operation = call.operation;
    const write = isAgentWrite(operation);
    const reference = write
      ? operation.action === "reply"
        ? operation.request.reference
        : operation.agent.reference
      : undefined;
    const execute = (activeSignal: AbortSignal) =>
      call.scope === "owner"
        ? serve(
            operation,
            { holder: { kind: "computer" }, active: () => !activeSignal.aborted },
            activeSignal,
          )
        : remote.withPeer<AsyncIterable<AgentRecord>>(
            call.target,
            activeSignal,
            ({ status, peer, source, target }) => {
              if (!status.features.includes(CLI_AGENT_FEATURE))
                return single({ kind: "error", code: "update_daemon" });
              return peer.agent(target.generation, source, operation, activeSignal);
            },
            write,
          );
    try {
      if (
        reference &&
        (call.scope === "remote" || (await needsMachineAdmission(reference, signal)))
      ) {
        if (!allowWrites) {
          yield { kind: "error", code: "remote_write_disabled" };
          return;
        }
        yield await approvals.run(
          caller,
          {
            action: operation.action === "reply" ? "Reply to agent" : "Stop agent",
            target: `${reference.environmentId} / ${reference.coreId} / ${reference.address}`,
          },
          async (writeSignal) => {
            const records = await execute(writeSignal);
            return "kind" in records ? records : writeReceipt(records);
          },
          signal,
          (result) => {
            if (result.kind === "agent_error" && result.code === "outcome_unknown")
              throw new Error("Agent operation outcome is unknown.");
            return (
              result.kind === "stopped" ||
              (result.kind === "reply" && result.result.status === "sent")
            );
          },
        );
        return;
      }
      const records = await execute(signal);
      if ("kind" in records) yield records;
      else yield* records;
    } catch (error: unknown) {
      if (!signal.aborted)
        yield {
          kind: "error",
          code: error instanceof RemoteComputerFailure ? error.code : "failed",
        };
    }
  };
}

interface AgentTargetOptions extends RemoteLinkOptions {
  access: AccessAuthority;
  allowWrites: boolean;
  shutdown: AbortSignal;
  serve: ServeAgent;
  recordReplied(device: string, request: InboxRequest): void;
}

export async function serveCliAgentTarget(
  request: ApiRequest,
  response: ApiResponse,
  origin: URL,
  options: AgentTargetOptions,
  channel?: ChannelCaller,
): Promise<void> {
  if (request.method !== "POST") return reject(response, 405, "method_not_allowed");
  const { access } = options;
  const session = channel ? undefined : accessSessionCookie(origin).read(request.headers.cookie);
  const active = () =>
    channel ? channel.active() : Boolean(session && access.hasSession(session));
  if (!active()) return reject(response, 401, "session_required");
  const writing = request.url === CLI_AGENT_WRITE_PATH;
  const closed = new AbortController();
  const stop = onApiClose(response, () => closed.abort());
  const signal = AbortSignal.any([closed.signal, channel?.lifetime ?? options.shutdown]);
  const denied = (code: "link_changed" | "remote_write_disabled" | "device_revoked") =>
    writeAgentRecords(response, single({ kind: "error", code }));
  try {
    const body = await readJson(request, MAX_RELAY_REQUEST_BODY);
    const legacy = channel
      ? undefined
      : (writing ? remoteAgentWriteSchema : remoteAgentReadSchema).safeParse(body);
    const parsed =
      legacy ?? (writing ? channelAgentWriteSchema : channelAgentReadSchema).safeParse(body);
    if (!parsed.success) return reject(response, 400, "invalid_request");
    let device = channel?.deviceId;
    let sourceKey = channel?.publicKey;
    if (session && legacy?.success) {
      const proof = legacy.data;
      device = writing
        ? (await access.authorizeNotificationDevice("cli-agent-write", session, proof)) || undefined
        : undefined;
      const authorized = writing
        ? device && access.mayControlTerminals(session)
        : await access.authorizeSession("cli-agent-read", session, proof);
      if (!authorized) return denied("device_revoked");
      sourceKey = encodeComputerKey(proof.key);
    }
    if (!active() || !sourceKey) return denied("device_revoked");
    if (writing && !options.allowWrites) return denied("remote_write_disabled");
    const currentLink = await checkRemoteComputerLink(options, parsed.data, sourceKey, signal);
    if (signal.aborted || response.destroyed) return;
    if (!currentLink) return denied("link_changed");
    if (!active()) return denied("device_revoked");
    const repliedBy = writing ? device : undefined;
    await writeAgentRecords(
      response,
      options.serve(
        parsed.data.operation,
        {
          holder: {
            kind: "device",
            name:
              (channel ? channel.deviceName() : session && access.sessionDeviceName(session)) ??
              null,
          },
          active: () => currentLink() && active(),
          ...(session && { watch: (controller) => access.watchAccessSession(session, controller) }),
          ...(repliedBy && { replied: (answered) => options.recordReplied(repliedBy, answered) }),
        },
        signal,
      ),
    );
  } finally {
    stop();
  }
}
