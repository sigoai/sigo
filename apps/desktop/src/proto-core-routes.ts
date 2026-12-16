import { hostname } from "node:os";

import {
  CoreManagementService,
  CorePowerEventKind,
  CorePowerState,
  CoreSelectOutcome,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  OWNER_ONLY_DOMAIN_CODE,
  StatusCode,
  type AccountLinkLogin as ProtoAccountLinkLogin,
  type CoreLogEntry as ProtoCoreLogEntry,
  type GetCoreStateResponse as ProtoGetCoreStateResponse,
  type LinkedAccountInfo as ProtoLinkedAccountInfo,
} from "@sigo/daemon-protocol";
import {
  ACCOUNT_LINK_PATH,
  ACCOUNT_LINK_STATUS_PATH,
  accountLinkRequestSchema,
  accountLinkStatusSchema,
  CORE_LOG_PATH,
  CORE_POWER_PATH,
  CORE_SELECT_PATH,
  CORE_STATE_PATH,
  coreLogEntrySchema,
  corePowerEventSchema,
  coreSelectRequestSchema,
  ENVIRONMENT_HELLO_PATH,
  ENVIRONMENT_STREAM_PATH,
  HOST_DAEMON_STATUS_PATH,
  LOCAL_ENVIRONMENT_PATH,
  type AccountLinkStatus,
  type CoreLogEntry,
  type CoreState,
} from "@sigo/environment/contract";
import { ProtoCoreUnavailableError, streamProtoEnvironment } from "@sigo/environment/proto-hello";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";

import { dispatchProtoAccessRoute } from "./proto-access-routes.ts";
import { dispatchProtoBotsRoute } from "./proto-bots-routes.ts";
import { MAX_LOCAL_API_BODY_BYTES, parseJsonBody } from "./proto-http-utils.ts";
import { dispatchProtoInboxRoute } from "./proto-inbox-routes.ts";
import { dispatchProtoModelAccessRoute } from "./proto-model-access-routes.ts";
import { dispatchProtoNotificationsRoute } from "./proto-notifications-routes.ts";
import { dispatchProtoTerminalDirectoryRoute } from "./proto-terminal-directory.ts";
import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

export interface ProtoRouteRequest {
  readonly method: string;
  readonly path: string;
  readonly body?: Uint8Array;
  readonly signal: AbortSignal;
}

function decodeAccountLinkStatus(
  linked: ProtoLinkedAccountInfo | undefined,
  login: ProtoAccountLinkLogin | undefined,
): AccountLinkStatus {
  return accountLinkStatusSchema.parse({
    linked: linked
      ? {
          service: linked.service,
          accountId: linked.accountId,
          ...(linked.accountName ? { accountName: linked.accountName } : {}),
        }
      : null,
    login: login
      ? {
          state: login.state,
          service: login.service,
          userCode: login.userCode ?? null,
          verificationUri: login.verificationUri ?? null,
          expiresAt: login.expiresAtMs ?? null,
          ...(login.quota !== undefined ? { quota: login.quota } : {}),
          ...(login.reason !== undefined ? { reason: login.reason } : {}),
        }
      : null,
  });
}

function decodeCoreState(response: ProtoGetCoreStateResponse): CoreState {
  const report = response.current;
  const sourceKind =
    report?.source?.kind === "explicit" ||
    report?.source?.kind === "selected" ||
    report?.source?.kind === "scanned"
      ? report.source.kind
      : "scanned";
  const source: CoreState["current"]["source"] = {
    kind: sourceKind,
    sockets: [...(report?.source?.sockets ?? [])],
  };
  const current: CoreState["current"] =
    report?.state === "reachable"
      ? { source, state: "reachable", coreIds: [...report.coreIds] }
      : { source, state: "unreachable" };
  const candidates: CoreState["candidates"] = response.candidates.map((candidate) =>
    candidate.state === "reachable"
      ? {
          socket: candidate.socket,
          state: "reachable",
          coreId: candidate.coreId ?? "",
          terminals: candidate.terminals ?? 0,
        }
      : { socket: candidate.socket, state: "unreachable" },
  );
  return { current, candidates };
}

function decodeCoreLogEntry(entry: ProtoCoreLogEntry): CoreLogEntry {
  return coreLogEntrySchema.parse({
    at: entry.atMs,
    kind: entry.kind,
    detail: entry.detail,
    ...(entry.scope !== undefined ? { scope: entry.scope } : {}),
    ...(entry.stage !== undefined ? { stage: entry.stage } : {}),
    ...(entry.code !== undefined ? { code: entry.code } : {}),
    ...(entry.durationMs !== undefined ? { durationMs: entry.durationMs } : {}),
    ...(entry.attempt !== undefined ? { attempt: entry.attempt } : {}),
    ...(entry.generation !== undefined ? { generation: entry.generation } : {}),
    ...(entry.outcome !== undefined ? { outcome: entry.outcome } : {}),
  });
}

function decodeSelectOutcome(outcome: CoreSelectOutcome): "selected" | "explicit" | "not_found" {
  switch (outcome) {
    case CoreSelectOutcome.SELECTED:
      return "selected";
    case CoreSelectOutcome.EXPLICIT:
      return "explicit";
    default:
      return "not_found";
  }
}

function decodePowerState(state: CorePowerState): "suspended" | "probing" | "idle" {
  switch (state) {
    case CorePowerState.SUSPENDED:
      return "suspended";
    case CorePowerState.PROBING:
      return "probing";
    default:
      return "idle";
  }
}

function mapRpcErrorToResponse(error: unknown): Response | undefined {
  if (!isDaemonRpcError(error)) return undefined;
  if (
    error.domainCode === OWNER_ONLY_DOMAIN_CODE ||
    error.status === StatusCode.PERMISSION_DENIED
  ) {
    return Response.json({ error: "owner_only" }, { status: 403 });
  }
  if (
    error.domainCode === INVALID_REQUEST_DOMAIN_CODE ||
    error.status === StatusCode.INVALID_ARGUMENT
  ) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  return undefined;
}

/**
 * Dispatches Local-owner Environment, Account link, Core management, and Host daemon status routes
 * directly onto generated Protobuf RPCs (`EnvironmentService` and `CoreManagementService`) over
 * Desktop's shared Unix domain socket mux (SIGO-840).
 */
export async function dispatchProtoOwnerRoute(
  unix: DesktopUnixDaemonConnection,
  request: ProtoRouteRequest,
): Promise<Response> {
  const screenshotReply = await dispatchProtoTerminalDirectoryRoute(unix, request);
  if (screenshotReply) return screenshotReply;

  const accessReply = await dispatchProtoAccessRoute(unix, request);
  if (accessReply) return accessReply;

  const inboxReply = await dispatchProtoInboxRoute(unix, request);
  if (inboxReply) return inboxReply;

  const notificationsReply = await dispatchProtoNotificationsRoute(unix, request);
  if (notificationsReply) return notificationsReply;

  const botsReply = await dispatchProtoBotsRoute(unix, request);
  if (botsReply) return botsReply;

  const modelAccessReply = await dispatchProtoModelAccessRoute(unix, request);
  if (modelAccessReply) return modelAccessReply;

  const pathname = request.path.split("?", 1)[0] ?? request.path;
  if (request.body && request.body.byteLength > MAX_LOCAL_API_BODY_BYTES) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }

  try {
    if (pathname === ENVIRONMENT_HELLO_PATH) {
      const result = await unix.hello(request.signal);
      return Response.json(result.reply, { status: 200 });
    }

    if (pathname === ENVIRONMENT_STREAM_PATH) {
      const session = await unix.session(request.signal);
      const controller = new AbortController();
      const active = AbortSignal.any([request.signal, controller.signal]);
      const iterator = streamProtoEnvironment(session, active)[Symbol.asyncIterator]();
      let firstEvent: unknown;
      try {
        const first = await iterator.next();
        if (first.done) {
          return Response.json({ error: "core_unavailable" }, { status: 503 });
        }
        firstEvent = first.value;
      } catch (error: unknown) {
        if (error instanceof ProtoCoreUnavailableError) {
          return Response.json({ error: "core_unavailable" }, { status: 503 });
        }
        throw error;
      }
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(sink) {
          sink.enqueue(encoder.encode(JSON.stringify(firstEvent) + "\n"));
          void (async () => {
            try {
              while (!active.aborted) {
                const next = await iterator.next();
                if (next.done) break;
                sink.enqueue(encoder.encode(JSON.stringify(next.value) + "\n"));
              }
            } catch {
              // Stream cancelled or daemon closed.
            } finally {
              try {
                sink.close();
              } catch {
                // Stream already closed.
              }
            }
          })();
        },
        cancel() {
          controller.abort();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "application/x-ndjson",
          "Cache-Control": "no-store, no-transform",
        },
      });
    }

    if (pathname === HOST_DAEMON_STATUS_PATH) {
      try {
        const hostDaemon = await unix.unary(
          CoreManagementService.method.getHostDaemonStatus,
          {},
          request.signal,
        );
        return Response.json(
          { host: hostDaemon.host, pid: hostDaemon.pid, startedAt: hostDaemon.startedAtMs },
          { status: 200 },
        );
      } catch (error: unknown) {
        // Fall back to `EnvironmentService/Status` for minimal mock daemons that do not register `CoreManagementService`.
        if (!isDaemonRpcError(error) || error.status !== StatusCode.UNIMPLEMENTED) throw error;
        const status = await unix.status(request.signal);
        const daemon = status.daemon;
        if (!daemon) throw new Error("Missing daemon descriptor.", { cause: error });
        return Response.json(
          { host: daemon.host, pid: daemon.pid, startedAt: daemon.startedAtMs },
          { status: 200 },
        );
      }
    }

    if (pathname === LOCAL_ENVIRONMENT_PATH) {
      try {
        const env = await unix.unary(
          CoreManagementService.method.getLocalEnvironment,
          {},
          request.signal,
        );
        return Response.json({ id: env.id, name: env.name }, { status: 200 });
      } catch (error: unknown) {
        if (!isDaemonRpcError(error) || error.status !== StatusCode.UNIMPLEMENTED) throw error;
        const status = await unix.status(request.signal);
        const id = status.daemon?.environmentId;
        if (!id) throw new Error("Missing daemon environmentId.", { cause: error });
        return Response.json({ id, name: hostname() }, { status: 200 });
      }
    }

    if (pathname === ACCOUNT_LINK_STATUS_PATH) {
      const reply = await unix.unary(
        CoreManagementService.method.getAccountLinkStatus,
        {},
        request.signal,
      );
      return Response.json(decodeAccountLinkStatus(reply.linked, reply.login), { status: 200 });
    }

    if (pathname === ACCOUNT_LINK_PATH) {
      const json = parseJsonBody(request.body);
      const parsed = json.ok ? accountLinkRequestSchema.safeParse(json.value) : undefined;
      if (!parsed?.success) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      const reply = await unix.unary(
        CoreManagementService.method.linkAccount,
        {
          service: parsed.data.service,
          ...(parsed.data.bearer !== undefined ? { bearer: parsed.data.bearer } : {}),
        },
        request.signal,
      );
      return Response.json(decodeAccountLinkStatus(reply.linked, reply.login), { status: 200 });
    }

    if (pathname === CORE_STATE_PATH) {
      const reply = await unix.unary(CoreManagementService.method.getCoreState, {}, request.signal);
      return Response.json(decodeCoreState(reply), { status: 200 });
    }

    if (pathname === CORE_SELECT_PATH) {
      const json = parseJsonBody(request.body);
      const parsed = json.ok ? coreSelectRequestSchema.safeParse(json.value) : undefined;
      if (!parsed?.success) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      const reply = await unix.unary(
        CoreManagementService.method.selectCore,
        { socket: parsed.data.socket },
        request.signal,
      );
      return Response.json({ outcome: decodeSelectOutcome(reply.outcome) }, { status: 200 });
    }

    if (pathname === CORE_LOG_PATH) {
      const reply = await unix.unary(CoreManagementService.method.getCoreLog, {}, request.signal);
      return Response.json({ entries: reply.entries.map(decodeCoreLogEntry) }, { status: 200 });
    }

    if (pathname === CORE_POWER_PATH) {
      const json = parseJsonBody(request.body);
      const parsed = json.ok ? corePowerEventSchema.safeParse(json.value) : undefined;
      if (!parsed?.success) {
        return Response.json({ error: "invalid_request" }, { status: 400 });
      }
      const event =
        parsed.data.event === "suspend" ? CorePowerEventKind.SUSPEND : CorePowerEventKind.RESUME;
      const reply = await unix.unary(
        CoreManagementService.method.reportCorePower,
        { event, atMs: parsed.data.at },
        request.signal,
      );
      return Response.json({ ok: true, state: decodePowerState(reply.state) }, { status: 200 });
    }

    // Ensure Unix socket hello succeeded (and surface update_client/update_daemon as 426) before
    // reporting 404 for unknown routes.
    await unix.hello(request.signal);
    return Response.json({ error: "not_found" }, { status: 404 });
  } catch (error: unknown) {
    if (request.signal.aborted || error instanceof EnvironmentUpdateRequired) throw error;
    const mapped = mapRpcErrorToResponse(error);
    if (mapped) return mapped;
    throw error;
  }
}
