import { DEVICE_ACCESS_PATHS, OWNER_ACCESS_PATHS } from "../../../contexts/access/src/contract.ts";
import {
  callProtoAccessRoute,
  isProtoAccessPath,
  mapProtoAccessError,
} from "../../../contexts/environment/src/client/proto-access.ts";
import { ENVIRONMENT_STREAM_PATH } from "../../../contexts/environment/src/contract.ts";
import {
  followUpAuthorizationPath,
  followUpAuthorizationRequestSchema,
  followUpResponderProbePath,
  followUpResponderProbeRequestSchema,
} from "../../../contexts/explainers/src/contract.ts";
import { INBOX_DISPLAY_SUBSCRIPTION_PATH } from "../../../contexts/terminals/src/contract.ts";
import {
  CoreManagementService,
  createDaemonRpcClient,
  encodeOpenHeader,
  EnvironmentService,
  EnvironmentStreamService,
  FollowUpResponderKind,
  isDaemonRpcError,
  LayoutService,
  SourceComparisonService,
  StatusCode,
} from "../../../packages/daemon-protocol/src/index.ts";
import type { Session } from "../../../packages/secure-channel/src/index.ts";
import { createDevice, openTestChannel, type EnvironmentTarget } from "../environment-client.ts";
import {
  callProtoInboxUnaryAsResponse,
  streamProtoInboxAsNdjsonResponse,
  streamProtoInboxDisplayAsNdjsonResponse,
} from "./inbox.ts";
import { callProtoLayoutHttpRoute, streamProtoLayoutWatchAsNdjsonResponse } from "./layout.ts";
import { connectProtoLocalDaemon } from "./local-client.ts";
import { streamProtoEnvironmentAsNdjsonResponse } from "./local-owner.ts";
import type { ProtoBackendRegistry, ProtoLocalOwnerContext } from "./registry.ts";
import {
  callProtoTerminalDirectoryHttpRoute,
  isProtoTerminalDirectoryPath,
  streamProtoTerminalPreviewsAsNdjsonResponse,
} from "./terminal-directory.ts";

const DEVICE_PATHS: readonly string[] = [
  ...Object.values(DEVICE_ACCESS_PATHS),
  ...Object.values(OWNER_ACCESS_PATHS),
  ENVIRONMENT_STREAM_PATH,
  "/api/layout/watch",
  "/api/terminals",
  "/api/companion",
];

const LOCAL_OWNER_ACCESS_PATHS: readonly string[] = [
  ...Object.values(OWNER_ACCESS_PATHS),
  ...Object.values(DEVICE_ACCESS_PATHS),
];

function isSession(value: unknown): value is Session {
  return (
    typeof value === "object" &&
    value !== null &&
    "openStream" in value &&
    typeof value.openStream === "function" &&
    "close" in value &&
    typeof value.close === "function"
  );
}

async function dispatchProtoRouteOnSession(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<{ status: number; body: unknown }> {
  if (isProtoAccessPath(path)) {
    const reply = await callProtoAccessRoute(session, path, body, signal);
    if (reply) return reply;
  }
  if (isProtoTerminalDirectoryPath(path)) {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const response = await callProtoTerminalDirectoryHttpRoute(rpc, path, body, signal);
      return { status: response.status, body: await response.json() };
    } finally {
      rpc.dispose();
    }
  }
  if (path === ENVIRONMENT_STREAM_PATH || path === "/api/layout/watch") {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const options = { ...(signal && { signal }), deadlineMs: 15_000 };
      if (path === ENVIRONMENT_STREAM_PATH) {
        const iterable = rpc.serverStream(
          EnvironmentStreamService.method.streamEnvironment,
          {},
          options,
        );
        const iterator = iterable[Symbol.asyncIterator]();
        await iterator.next();
        await iterator.return?.();
        return { status: 200, body: {} };
      }
      const coreId =
        typeof body === "object" &&
        body !== null &&
        "coreId" in body &&
        typeof body.coreId === "string"
          ? body.coreId
          : "";
      const iterable = rpc.serverStream(
        LayoutService.method.watchLayout,
        { coreIds: coreId ? [coreId] : [] },
        options,
      );
      const iterator = iterable[Symbol.asyncIterator]();
      await iterator.next();
      await iterator.return?.();
      return { status: 200, body: {} };
    } catch (error) {
      if (isDaemonRpcError(error)) {
        const code = error.domainCode;
        if (error.status === StatusCode.UNAUTHENTICATED) {
          return { status: 401, body: { error: code || "session_required" } };
        }
        if (error.status === StatusCode.PERMISSION_DENIED) {
          return { status: 403, body: { error: code || "forbidden" } };
        }
        if (error.status === StatusCode.NOT_FOUND) {
          return { status: 404, body: { error: code || "not_found" } };
        }
        if (error.status === StatusCode.INVALID_ARGUMENT) {
          return { status: 400, body: { error: code || "invalid_request" } };
        }
        return { status: 500, body: { error: code || "internal" } };
      }
      return mapProtoAccessError(error);
    } finally {
      rpc.dispose();
    }
  }
  if (path === "/api/core" || path === "/api/core/select" || path === "/api/core/log") {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const options = { ...(signal && { signal }), deadlineMs: 15_000 };
      if (path === "/api/core") {
        await rpc.unary(CoreManagementService.method.getCoreState, {}, options);
        return { status: 200, body: {} };
      }
      if (path === "/api/core/select") {
        const socket =
          typeof body === "object" &&
          body !== null &&
          "socket" in body &&
          typeof body.socket === "string"
            ? body.socket
            : "";
        await rpc.unary(CoreManagementService.method.selectCore, { socket }, options);
        return { status: 200, body: {} };
      }
      await rpc.unary(CoreManagementService.method.getCoreLog, {}, options);
      return { status: 200, body: {} };
    } catch (error) {
      if (isDaemonRpcError(error)) {
        const code = error.domainCode;
        if (error.status === StatusCode.PERMISSION_DENIED) {
          return { status: 403, body: { error: code || "owner_only" } };
        }
        if (error.status === StatusCode.UNAUTHENTICATED) {
          return { status: 401, body: { error: code || "session_required" } };
        }
        if (error.status === StatusCode.INVALID_ARGUMENT) {
          return { status: 400, body: { error: code || "invalid_request" } };
        }
        return { status: 500, body: { error: code || "internal" } };
      }
      return mapProtoAccessError(error);
    } finally {
      rpc.dispose();
    }
  }
  if (path === followUpAuthorizationPath) {
    const parsed = followUpAuthorizationRequestSchema.safeParse(body);
    if (!parsed.success) return { status: 400, body: { code: "invalid_request" } };
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const result = await rpc.unary(
        SourceComparisonService.method.authorizeFollowUp,
        { operationId: crypto.randomUUID(), ...parsed.data },
        { ...(signal && { signal }), deadlineMs: 15_000 },
      );
      return { status: 200, body: { capability: result.capability } };
    } catch (error) {
      if (isDaemonRpcError(error)) {
        const code = error.domainCode || "follow_up_authorization_unavailable";
        if (error.status === StatusCode.UNAUTHENTICATED) return { status: 401, body: { code } };
        if (error.status === StatusCode.PERMISSION_DENIED) return { status: 403, body: { code } };
        if (error.status === StatusCode.NOT_FOUND) return { status: 404, body: { code } };
        if (error.status === StatusCode.INVALID_ARGUMENT) return { status: 400, body: { code } };
        return { status: 503, body: { code } };
      }
      return mapProtoAccessError(error);
    } finally {
      rpc.dispose();
    }
  }
  if (path === followUpResponderProbePath) {
    const parsed = followUpResponderProbeRequestSchema.safeParse(body);
    if (!parsed.success) return { status: 400, body: { code: "invalid_request" } };
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const result = await rpc.unary(
        SourceComparisonService.method.probeFollowUpResponder,
        parsed.data,
        { ...(signal && { signal }), deadlineMs: 15_000 },
      );
      return {
        status: 200,
        body: {
          responder:
            result.responder === FollowUpResponderKind.ORIGINAL_CONVERSATION
              ? "original-conversation"
              : "new-agent",
          busy: result.busy,
        },
      };
    } catch (error) {
      if (isDaemonRpcError(error)) {
        const code = error.domainCode || "follow_up_probe_unavailable";
        if (error.status === StatusCode.UNAUTHENTICATED) return { status: 401, body: { code } };
        if (error.status === StatusCode.PERMISSION_DENIED) return { status: 403, body: { code } };
        if (error.status === StatusCode.INVALID_ARGUMENT) return { status: 400, body: { code } };
        return { status: 503, body: { code } };
      }
      return mapProtoAccessError(error);
    } finally {
      rpc.dispose();
    }
  }
  if (path === "/api/companion") {
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const status = await rpc.unary(
        EnvironmentService.method.status,
        {},
        { ...(signal && { signal }), deadlineMs: 15_000 },
      );
      return {
        status: 200,
        body: {
          daemon: status.daemon ?? null,
          linkState: status.linkState,
          serviceOrigin: status.serviceOrigin,
          trustedDevices: status.trustedDevices,
          workbenchOrigin: status.workbenchOrigin,
          degraded: status.degraded,
        },
      };
    } catch (error) {
      if (isDaemonRpcError(error)) {
        const code = error.domainCode;
        if (error.status === StatusCode.PERMISSION_DENIED) {
          return { status: 403, body: { error: code || "forbidden" } };
        }
        if (error.status === StatusCode.UNAUTHENTICATED) {
          return { status: 401, body: { error: code || "session_required" } };
        }
        if (error.status === StatusCode.NOT_FOUND) {
          return { status: 404, body: { error: code || "not_found" } };
        }
        if (error.status === StatusCode.INVALID_ARGUMENT) {
          return { status: 400, body: { error: code || "invalid_request" } };
        }
        return { status: 500, body: { error: code || "internal" } };
      }
      return mapProtoAccessError(error);
    } finally {
      rpc.dispose();
    }
  }
  return { status: 404, body: { error: "not_found" } };
}

/**
 * Execute a Relay `environmentFetch` call over Protobuf RPCs on an already-opened Noise NK `Session`.
 */
export async function protoEnvironmentFetch(
  path: string,
  bodyText: string,
  session: Session | null,
  signal: AbortSignal,
): Promise<{ response: Response; session: Session }> {
  if (!session) {
    throw new Error("The fixture must open a Secure channel before sending requests.");
  }
  let parsedBody: unknown = {};
  if (bodyText.length > 0) {
    try {
      parsedBody = JSON.parse(bodyText);
    } catch {
      return {
        response: Response.json({ error: "invalid_request" }, { status: 400 }),
        session,
      };
    }
  }
  if (path === ENVIRONMENT_STREAM_PATH) {
    const response = await streamProtoEnvironmentAsNdjsonResponse(
      session,
      () => {},
      signal,
      parsedBody,
    );
    return { response, session };
  }
  if (
    path === "/api/inbox" ||
    path === "/api/inbox/mark" ||
    path === "/api/inbox/preview" ||
    path === "/api/inbox/reply" ||
    path === "/api/inbox/approval"
  ) {
    const response = await callProtoInboxUnaryAsResponse(session, path, parsedBody, signal);
    return { response, session };
  }
  if (path === "/api/inbox/stream") {
    const response = await streamProtoInboxAsNdjsonResponse(session, () => {}, parsedBody, signal);
    return { response, session };
  }
  if (path === INBOX_DISPLAY_SUBSCRIPTION_PATH) {
    const response = await streamProtoInboxDisplayAsNdjsonResponse(
      session,
      () => {},
      parsedBody,
      signal,
    );
    return { response, session };
  }
  if (isProtoTerminalDirectoryPath(path)) {
    if (
      path === "/api/terminal/previews" &&
      typeof parsedBody === "object" &&
      parsedBody !== null &&
      "subscription" in parsedBody
    ) {
      const response = await streamProtoTerminalPreviewsAsNdjsonResponse(
        session,
        parsedBody,
        () => {},
        signal,
      );
      return { response, session };
    }
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const response = await callProtoTerminalDirectoryHttpRoute(rpc, path, parsedBody, signal);
      return { response, session };
    } finally {
      rpc.dispose();
    }
  }
  if (path === "/api/layout" || path === "/api/layout/edit" || path === "/api/layout/watch") {
    if (path === "/api/layout" && Buffer.byteLength(bodyText, "utf8") > 4096) {
      const stream = session.openStream({
        priority: "control",
        metadata: encodeOpenHeader({
          method: LayoutService.method.readLayout.path,
          deadlineMs: 0,
          traceId: "",
        }),
      });
      await stream.send(new TextEncoder().encode(bodyText));
      stream.close();
      const iter = stream.messages[Symbol.asyncIterator]();
      await iter.next();
      return {
        response: Response.json({ error: "payload_too_large" }, { status: 413 }),
        session,
      };
    }
    if (path === "/api/layout/watch") {
      const response = await streamProtoLayoutWatchAsNdjsonResponse(
        session,
        parsedBody,
        () => {},
        signal,
      );
      return { response, session };
    }
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const response = await callProtoLayoutHttpRoute(rpc, path, parsedBody, signal);
      return { response, session };
    } finally {
      rpc.dispose();
    }
  }
  const reply = await dispatchProtoRouteOnSession(session, path, parsedBody, signal);
  return {
    response: Response.json(reply.body ?? {}, { status: reply.status }),
    session,
  };
}

async function handleLocalOwnerAccess(
  context: ProtoLocalOwnerContext,
  path: string,
  body: unknown,
): Promise<Response> {
  const client = await connectProtoLocalDaemon(context.stateDirectory);
  try {
    const reply = await dispatchProtoRouteOnSession(client.session, path, body, context.signal);
    return Response.json(reply.body ?? {}, { status: reply.status });
  } finally {
    client.close();
  }
}

/**
 * Register SIGO-838 Access (Device + Owner) and Relay proto handlers onto the shared test-helper
 * registry (`docs/agents/proto-test-helpers.md`).
 */
export function registerProtoAccessRoutes(registry: ProtoBackendRegistry): void {
  for (const path of LOCAL_OWNER_ACCESS_PATHS) {
    registry.registerLocalOwnerRoute(path, (context, body) =>
      handleLocalOwnerAccess(context, path, body),
    );
  }

  for (const path of DEVICE_PATHS) {
    registry.registerDeviceRequestHandler(
      path,
      async (target, routePath, body, existingSession) => {
        const envTarget = target as EnvironmentTarget;
        const provided = isSession(existingSession) ? existingSession : undefined;
        if (!provided) {
          const temporary = await openTestChannel(envTarget, await createDevice());
          try {
            const reply = await dispatchProtoRouteOnSession(
              temporary.session,
              routePath,
              body,
              AbortSignal.timeout(15_000),
            );
            return { status: reply.status, body: reply.body, session: undefined };
          } finally {
            temporary.session.close();
          }
        }
        const reply = await dispatchProtoRouteOnSession(
          provided,
          routePath,
          body,
          AbortSignal.timeout(15_000),
        );
        return { status: reply.status, body: reply.body, session: provided };
      },
    );
  }

  registry.registerDeviceStreamHandler(
    ENVIRONMENT_STREAM_PATH,
    async (_target, _path, _body, existingSession) => {
      if (!isSession(existingSession)) {
        throw new Error("Proto environmentStream requires an active Noise NK session.");
      }
      const controller = new AbortController();
      const response = await streamProtoEnvironmentAsNdjsonResponse(
        existingSession,
        () => {},
        AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)]),
      );
      async function* lines() {
        let pending = "";
        const decode = new TextDecoder();
        const reader = response.body?.getReader();
        try {
          if (!reader) return;
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            pending += decode.decode(chunk.value, { stream: true });
            for (let end = pending.indexOf("\n"); end !== -1; end = pending.indexOf("\n")) {
              yield JSON.parse(pending.slice(0, end)) as unknown;
              pending = pending.slice(end + 1);
            }
          }
        } finally {
          await reader?.cancel();
        }
      }
      return { status: response.status, lines: lines(), close: () => controller.abort() };
    },
  );
}
