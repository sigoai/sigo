import type { IncomingMessage, ServerResponse } from "node:http";

import { accessSessionCookie } from "@sigo/access/server";
import { loadAccountLink, readAccountLinkStatus } from "@sigo/environment/server";
import { MAX_RELAY_REQUEST_BODY } from "@sigo/relay/contract";
import type { InboxRequest, TerminalReference } from "@sigo/terminals/contract";

import type { AccessAuthority } from "./access-authority.ts";
import {
  CLI_AGENT_FEATURE,
  CLI_AGENT_WRITE_PATH,
  isAgentWrite,
  remoteAgentReadSchema,
  remoteAgentWriteSchema,
  REMOTE_AGENT_ADMISSION_FEATURE,
  type AgentCall,
  type AgentRecord,
} from "./cli-agent-contract.ts";
import { writeAgentRecords } from "./cli-agent-stream.ts";
import type { ServeAgent } from "./cli-agent.ts";
import { readJson, reject } from "./http-io.ts";
import type { NativeCaller } from "./native-caller.ts";
import type { OperationApprovals } from "./operation-approvals.ts";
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
            ({ hello, peer, session, source, target }) => {
              if (hello.result.kind === "incompatible")
                return single({ kind: "error", code: hello.result.action });
              if (!hello.daemon.features.includes(CLI_AGENT_FEATURE))
                return single({ kind: "error", code: "update_daemon" });
              return peer
                .withSignal(activeSignal)
                .agent(
                  session,
                  target.generation,
                  source,
                  operation,
                  hello.daemon.features.includes(REMOTE_AGENT_ADMISSION_FEATURE),
                );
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

interface AgentTargetOptions {
  stateDirectory: string;
  environmentId: string;
  environmentKey: string;
  access: AccessAuthority;
  allowWrites: boolean;
  shutdown: AbortSignal;
  serve: ServeAgent;
  recordReplied(device: string, request: InboxRequest): void;
}

export async function serveCliAgentTarget(
  request: IncomingMessage,
  response: ServerResponse,
  origin: URL,
  options: AgentTargetOptions,
): Promise<void> {
  if (request.method !== "POST") return reject(response, 405, "method_not_allowed");
  const { access, environmentId, stateDirectory } = options;
  const session = accessSessionCookie(origin).read(request.headers.cookie);
  if (!session || !access.hasSession(session)) return reject(response, 401, "session_required");
  const writing = request.url === CLI_AGENT_WRITE_PATH;
  const closed = new AbortController();
  const onClose = () => closed.abort();
  response.once("close", onClose);
  const signal = AbortSignal.any([closed.signal, options.shutdown]);
  const denied = (code: "link_changed" | "remote_write_disabled" | "device_revoked") =>
    writeAgentRecords(response, single({ kind: "error", code }));
  try {
    const body = await readJson(request, MAX_RELAY_REQUEST_BODY);
    const parsed = (writing ? remoteAgentWriteSchema : remoteAgentReadSchema).safeParse(body);
    if (!parsed.success) return reject(response, 400, "invalid_request");
    const { key, source, generation, operation } = parsed.data;
    const device = writing
      ? await access.authorizeNotificationDevice("cli-agent-write", session, parsed.data)
      : undefined;
    const authorized = writing
      ? device && access.mayControlTerminals(session)
      : await access.authorizeSession("cli-agent-read", session, parsed.data);
    if (!authorized) return denied("device_revoked");
    if (writing && !options.allowWrites) return denied("remote_write_disabled");
    const link = loadAccountLink(stateDirectory);
    if (!link || link.unlinkedAt || source.id === environmentId) return denied("link_changed");
    const sourceKey = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(key.x, "base64url"),
      Buffer.from(key.y, "base64url"),
    ]).toString("base64url");
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(4_000)]);
    const [destination, caller] = await Promise.all([
      readAccountLinkStatus(link, environmentId, bounded, options.environmentKey),
      readAccountLinkStatus(link, source.id, bounded, sourceKey),
    ]);
    const currentLink = () => {
      const current = loadAccountLink(stateDirectory);
      return (
        current &&
        !current.unlinkedAt &&
        current.service === link.service &&
        current.accountId === link.accountId &&
        current.linkedAt.getTime() === link.linkedAt.getTime()
      );
    };
    if (
      !destination?.active ||
      !destination.keyMatches ||
      destination.generation !== generation ||
      !caller?.active ||
      !caller.keyMatches ||
      caller.generation !== source.generation ||
      !currentLink()
    )
      return denied("link_changed");
    if (signal.aborted || response.destroyed) return;
    if (!access.hasSession(session)) return denied("device_revoked");
    await writeAgentRecords(
      response,
      options.serve(
        operation,
        {
          holder: { kind: "device", name: access.sessionDeviceName(session) ?? null },
          active: () => Boolean(currentLink() && access.hasSession(session)),
          watch: (controller) => access.watchAccessSession(session, controller),
          ...(device && { replied: (answered) => options.recordReplied(device, answered) }),
        },
        signal,
      ),
    );
  } finally {
    response.off("close", onClose);
  }
}
