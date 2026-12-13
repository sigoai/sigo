import { accessSessionCookie } from "@sigo/access/server";
import { isCoreFailure, type CoreSessions } from "@sigo/environment/server";
import { MAX_RELAY_REQUEST_BODY } from "@sigo/relay/contract";

import type { AccessAuthority } from "./access-authority.ts";
import type { ChannelCaller } from "./api-context.ts";
import {
  channelTerminalWriteSchema,
  CLI_TERMINAL_WRITE_FEATURE,
  remoteTerminalWriteSchema,
  type TerminalWriteCall,
  type TerminalWriteResult,
} from "./cli-terminal-write-contract.ts";
import type { TerminalWriteExecutor } from "./cli-terminal-write.ts";
import {
  onApiClose,
  readJson,
  reject,
  send,
  type ApiRequest,
  type ApiResponse,
} from "./http-io.ts";
import type { NativeCaller } from "./native-caller.ts";
import {
  checkRemoteComputerLink,
  encodeComputerKey,
  type RemoteLinkOptions,
} from "./remote-computer-access.ts";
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
          ({ status, peer, source, target }) => {
            if (!status.features.includes(CLI_TERMINAL_WRITE_FEATURE))
              return { kind: "error", code: "update_daemon" };
            return peer.terminalWrite(target.generation, source, operation, signal);
          },
          true,
        ),
      lifetime,
    );
  };
}

interface TargetOptions extends RemoteLinkOptions {
  access: AccessAuthority;
  allowWrites: boolean;
  shutdown: AbortSignal;
  serve: TerminalWriteExecutor;
}

export async function serveCliTerminalWriteTarget(
  request: ApiRequest,
  response: ApiResponse,
  origin: URL,
  options: TargetOptions,
  channel?: ChannelCaller,
): Promise<void> {
  if (request.method !== "POST") return reject(response, 405, "method_not_allowed");
  const { access } = options;
  const session = channel ? undefined : accessSessionCookie(origin).read(request.headers.cookie);
  if (!(channel?.active() || (session && access.hasSession(session))))
    return reject(response, 401, "session_required");
  const body = await readJson(request, MAX_RELAY_REQUEST_BODY);
  const legacy = channel ? undefined : remoteTerminalWriteSchema.safeParse(body);
  const parsed = legacy ?? channelTerminalWriteSchema.safeParse(body);
  if (!parsed.success) return reject(response, 400, "invalid_request");
  let sourceKey = channel?.publicKey;
  if (session && legacy?.success) {
    if (!(await access.authorizeSession("cli-terminal-write", session, legacy.data)))
      return reject(response, 403, "invalid_proof");
    sourceKey = encodeComputerKey(legacy.data.key);
  }
  const mayControl = () =>
    channel ? channel.active() : Boolean(session && access.mayControlTerminals(session));
  if (!mayControl() || !sourceKey) return reject(response, 403, "invalid_proof");

  const denied = (code: "link_changed" | "remote_write_disabled") =>
    send(response, 200, { kind: "error", code });
  if (!options.allowWrites) return denied("remote_write_disabled");
  const closed = new AbortController();
  const stop = onApiClose(response, () => closed.abort());
  const unwatch = session && access.watchAccessSession(session, closed);
  const signal = AbortSignal.any([closed.signal, channel?.lifetime ?? options.shutdown]);
  try {
    const currentLink = await checkRemoteComputerLink(options, parsed.data, sourceKey, signal);
    if (signal.aborted || response.destroyed) return;
    if (!currentLink || !mayControl()) return denied("link_changed");
    const result = await options.serve(
      parsed.data.operation,
      {
        kind: "device",
        name:
          (channel ? channel.deviceName() : session && access.sessionDeviceName(session)) ?? null,
      },
      signal,
      () => currentLink() && mayControl(),
    );
    if (!response.destroyed) send(response, 200, result);
  } finally {
    if (unwatch) unwatch();
    stop();
  }
}
