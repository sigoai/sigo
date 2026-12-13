import type { IncomingMessage, ServerResponse } from "node:http";

import { accessSessionCookie } from "@sigo/access/server";
import {
  isCoreFailure,
  loadAccountLink,
  readAccountLinkStatus,
  type CoreSessions,
} from "@sigo/environment/server";
import { MAX_RELAY_REQUEST_BODY } from "@sigo/relay/contract";

import type { AccessAuthority } from "./access-authority.ts";
import {
  CLI_TERMINAL_WRITE_FEATURE,
  remoteTerminalWriteSchema,
  type TerminalWriteCall,
  type TerminalWriteResult,
} from "./cli-terminal-write-contract.ts";
import type { TerminalWriteExecutor } from "./cli-terminal-write.ts";
import { readJson, reject, send } from "./http-io.ts";
import type { NativeCaller } from "./native-caller.ts";
import type { createRemoteComputers } from "./remote-computer.ts";

export type TerminalWriteProcedure = (
  call: TerminalWriteCall,
  caller: NativeCaller,
  signal: AbortSignal,
) => Promise<TerminalWriteResult>;

interface ProcedureOptions {
  serve: TerminalWriteExecutor;
  coreSessions: CoreSessions;
  environmentId: string;
  remote: ReturnType<typeof createRemoteComputers>;
  allowWrites: boolean;
  shutdown: AbortSignal;
  admit(
    caller: NativeCaller,
    facts: { action: string; target: string },
    execute: (signal: AbortSignal) => Promise<TerminalWriteResult>,
    signal: AbortSignal,
  ): Promise<TerminalWriteResult>;
}

export function createTerminalWriteProcedure(options: ProcedureOptions): TerminalWriteProcedure {
  return async (call, caller, signal) => {
    const { scope, operation } = call;
    const { environmentId, coreId, address } = operation.reference;
    const facts = {
      action: `terminal ${operation.action}`,
      target: `${environmentId}/${coreId}/${address}`,
    };
    const lifetime = AbortSignal.any([signal, options.shutdown]);
    if (environmentId !== (scope === "owner" ? options.environmentId : call.target.id))
      return { kind: "terminal_error", code: "terminal_unavailable" };
    if (scope === "owner") {
      const execute = (signal: AbortSignal) =>
        options.serve(operation, { kind: "computer" }, signal);
      try {
        const core = await options.coreSessions.find(coreId, lifetime);
        if (!core) return { kind: "terminal_error", code: "core_unavailable" };
        return core.machine ? options.admit(caller, facts, execute, lifetime) : execute(lifetime);
      } catch (error) {
        if (!isCoreFailure(error) && !lifetime.aborted) throw error;
        return { kind: "terminal_error", code: "core_unavailable" };
      }
    }
    if (!options.allowWrites) return { kind: "error", code: "remote_write_disabled" };
    return options.admit(
      caller,
      facts,
      (signal) =>
        options.remote.withPeer<TerminalWriteResult>(
          call.target,
          signal,
          ({ hello, peer, session, source, target }) => {
            if (hello.result.kind === "incompatible")
              return { kind: "error", code: hello.result.action };
            if (!hello.daemon.features.includes(CLI_TERMINAL_WRITE_FEATURE))
              return { kind: "error", code: "update_daemon" };
            return peer
              .withSignal(signal)
              .terminalWrite(session, target.generation, source, operation);
          },
          true,
        ),
      lifetime,
    );
  };
}

interface TargetOptions {
  stateDirectory: string;
  environmentId: string;
  environmentKey: string;
  access: AccessAuthority;
  allowWrites: boolean;
  shutdown: AbortSignal;
  serve: TerminalWriteExecutor;
}

export async function serveCliTerminalWriteTarget(
  request: IncomingMessage,
  response: ServerResponse,
  origin: URL,
  options: TargetOptions,
): Promise<void> {
  if (request.method !== "POST") return reject(response, 405, "method_not_allowed");
  const { access, environmentId, stateDirectory } = options;
  const session = accessSessionCookie(origin).read(request.headers.cookie);
  if (!session || !access.hasSession(session)) return reject(response, 401, "session_required");
  const parsed = remoteTerminalWriteSchema.safeParse(
    await readJson(request, MAX_RELAY_REQUEST_BODY),
  );
  if (!parsed.success) return reject(response, 400, "invalid_request");
  if (
    !(await access.authorizeSession("cli-terminal-write", session, parsed.data)) ||
    !access.mayControlTerminals(session)
  )
    return reject(response, 403, "invalid_proof");

  const denied = (code: "link_changed" | "remote_write_disabled" | "device_revoked") =>
    send(response, 200, { kind: "error", code });
  if (!options.allowWrites) return denied("remote_write_disabled");
  const { key, source, generation, operation } = parsed.data;
  const link = loadAccountLink(stateDirectory);
  if (!link || link.unlinkedAt || source.id === environmentId) return denied("link_changed");
  const sourceKey = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(key.x, "base64url"),
    Buffer.from(key.y, "base64url"),
  ]).toString("base64url");

  const closed = new AbortController();
  const onClose = () => closed.abort();
  response.once("close", onClose);
  const unwatch = access.watchAccessSession(session, closed);
  const signal = AbortSignal.any([closed.signal, options.shutdown]);
  const authorized = () => {
    const current = loadAccountLink(stateDirectory);
    return Boolean(
      current &&
      !current.unlinkedAt &&
      current.service === link.service &&
      current.accountId === link.accountId &&
      current.linkedAt.getTime() === link.linkedAt.getTime() &&
      access.hasSession(session) &&
      access.mayControlTerminals(session),
    );
  };
  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(4_000)]);
    const [destination, caller] = await Promise.all([
      readAccountLinkStatus(link, environmentId, bounded, options.environmentKey),
      readAccountLinkStatus(link, source.id, bounded, sourceKey),
    ]);
    if (signal.aborted || response.destroyed) return;
    if (
      !destination?.active ||
      !destination.keyMatches ||
      destination.generation !== generation ||
      !caller?.active ||
      !caller.keyMatches ||
      caller.generation !== source.generation ||
      !authorized()
    )
      return denied("link_changed");
    const result = await options.serve(
      operation,
      { kind: "device", name: access.sessionDeviceName(session) ?? null },
      signal,
      authorized,
    );
    if (!response.destroyed) send(response, 200, result);
  } finally {
    unwatch();
    response.off("close", onClose);
  }
}
