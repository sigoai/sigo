import {
  createDaemonRpcClient,
  FollowUpResponderKind,
  isDaemonRpcError,
  SourceComparisonService,
  StatusCode,
} from "@sigo/daemon-protocol";
import {
  followUpAuthorizationPath,
  followUpAuthorizationRequestSchema,
  followUpResponderProbePath,
  followUpResponderProbeRequestSchema,
} from "@sigo/explainers/contract";
import type { ChannelRead } from "@sigo/relay/channel-client";
import type { Session } from "@sigo/secure-channel";

const encoder = new TextEncoder();

function encodeJson(status: number, payload: unknown): ChannelRead {
  const bytes = encoder.encode(JSON.stringify(payload));
  return {
    head: { status, headers: { "content-type": "application/json" } },
    body: {
      async *[Symbol.asyncIterator]() {
        yield bytes;
      },
    },
  };
}

function mapDaemonStatus(status: StatusCode): number {
  if (status === StatusCode.UNAUTHENTICATED) return 401;
  if (status === StatusCode.PERMISSION_DENIED) return 403;
  if (status === StatusCode.NOT_FOUND) return 404;
  if (status === StatusCode.INVALID_ARGUMENT) return 400;
  return 503;
}

async function nextOperationId(): Promise<string> {
  return globalThis.crypto?.randomUUID?.() ?? (await import("expo-crypto")).randomUUID();
}

export async function openMobileExplainerChannelRequest(
  session: Session,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<ChannelRead> {
  if (path === followUpAuthorizationPath) {
    const parsed = followUpAuthorizationRequestSchema.safeParse(body);
    if (!parsed.success) return encodeJson(400, { code: "invalid_request" });
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const operationId = await nextOperationId();
      const result = await rpc.unary(
        SourceComparisonService.method.authorizeFollowUp,
        { operationId, ...parsed.data },
        { ...(signal && { signal }), deadlineMs: 11_000 },
      );
      return encodeJson(200, { capability: result.capability });
    } catch (error) {
      if (isDaemonRpcError(error)) {
        return encodeJson(mapDaemonStatus(error.status), {
          code: error.domainCode || "follow_up_authorization_unavailable",
        });
      }
      return encodeJson(503, { code: "follow_up_authorization_unavailable" });
    } finally {
      rpc.dispose();
    }
  }
  if (path !== followUpResponderProbePath) return encodeJson(404, { error: "not_found" });
  const parsed = followUpResponderProbeRequestSchema.safeParse(body);
  if (!parsed.success) return encodeJson(400, { code: "invalid_request" });
  const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
  try {
    const operationId = await nextOperationId();
    const result = await rpc.unary(
      SourceComparisonService.method.probeFollowUpResponder,
      { operationId, ...parsed.data },
      { ...(signal && { signal }), deadlineMs: 6_000 },
    );
    return encodeJson(200, {
      responder:
        result.responder === FollowUpResponderKind.ORIGINAL_CONVERSATION
          ? "original-conversation"
          : "new-agent",
      busy: result.busy,
    });
  } catch (error) {
    if (isDaemonRpcError(error)) {
      return encodeJson(mapDaemonStatus(error.status), {
        code: error.domainCode || "follow_up_probe_unavailable",
      });
    }
    return encodeJson(503, { code: "follow_up_probe_unavailable" });
  } finally {
    rpc.dispose();
  }
}
