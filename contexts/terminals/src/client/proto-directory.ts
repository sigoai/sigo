import {
  CONTROL_DENIED_DOMAIN_CODE,
  CORE_UNAVAILABLE_DOMAIN_CODE,
  createTraceId,
  encodeOpenHeader,
  INVALID_REQUEST_DOMAIN_CODE,
  isDaemonRpcError,
  METHOD_TERMINAL_RECORDS,
  OUTCOME_UNKNOWN_DOMAIN_CODE,
  OWNER_ONLY_DOMAIN_CODE,
  PREVIEW_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
  TERMINAL_UNAVAILABLE_DOMAIN_CODE,
} from "@sigo/daemon-protocol";
import type { Session, Stream, StreamOptions } from "@sigo/secure-channel";

export interface ProtoTerminalDirectoryErrorReply {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/**
 * Maps `TerminalDirectoryService` `DaemonRpcError` codes into canonical HTTP status + JSON body
 * payloads shared by Desktop main and Web channel-worker adapters.
 */
export function mapProtoTerminalDirectoryRpcError(
  error: unknown,
): ProtoTerminalDirectoryErrorReply | undefined {
  if (!isDaemonRpcError(error)) return undefined;
  const code = error.domainCode;
  if (error.status === StatusCode.UNAUTHENTICATED || code === "session_required") {
    return { status: 401, body: { error: code || "session_required" } };
  }
  if (code === OWNER_ONLY_DOMAIN_CODE) {
    return { status: 403, body: { error: OWNER_ONLY_DOMAIN_CODE } };
  }
  if (code === CONTROL_DENIED_DOMAIN_CODE || error.status === StatusCode.PERMISSION_DENIED) {
    return { status: 403, body: { error: code || CONTROL_DENIED_DOMAIN_CODE } };
  }
  if (code === INVALID_REQUEST_DOMAIN_CODE || error.status === StatusCode.INVALID_ARGUMENT) {
    return { status: 400, body: { error: INVALID_REQUEST_DOMAIN_CODE } };
  }
  if (code === TERMINAL_UNAVAILABLE_DOMAIN_CODE || error.status === StatusCode.NOT_FOUND) {
    return { status: 404, body: { error: TERMINAL_UNAVAILABLE_DOMAIN_CODE } };
  }
  if (code === OUTCOME_UNKNOWN_DOMAIN_CODE || error.status === StatusCode.DEADLINE_EXCEEDED) {
    return { status: 504, body: { error: OUTCOME_UNKNOWN_DOMAIN_CODE, outcomeUnknown: true } };
  }
  if (code === PREVIEW_UNAVAILABLE_DOMAIN_CODE) {
    return { status: 503, body: { error: PREVIEW_UNAVAILABLE_DOMAIN_CODE } };
  }
  if (code === CORE_UNAVAILABLE_DOMAIN_CODE || error.status === StatusCode.UNAVAILABLE) {
    return { status: 503, body: { error: CORE_UNAVAILABLE_DOMAIN_CODE } };
  }
  return undefined;
}

/**
 * Opens a raw binary revision-7 terminal records mux stream on an established Secure channel or
 * local mux `Session`, wiring abort cancellation and returning the channel-worker open shape.
 */
export function openProtoTerminalRecordsStream(
  session: Session,
  options: StreamOptions,
  signal?: AbortSignal,
): {
  stream: Stream;
  opened: {
    head: { status: number; headers: Record<string, string> };
    body: AsyncIterable<Uint8Array<ArrayBuffer>>;
  };
} {
  signal?.throwIfAborted();
  const stream = session.openStream({
    ...options,
    compressible: false,
    metadata: encodeOpenHeader({
      method: METHOD_TERMINAL_RECORDS,
      deadlineMs: 0,
      traceId: createTraceId(),
    }),
  });
  const cancel = () => stream.reset();
  signal?.addEventListener("abort", cancel, { once: true });
  void stream.finished.then(() => signal?.removeEventListener("abort", cancel));
  return {
    stream,
    opened: {
      head: { status: 200, headers: {} },
      body: stream.messages,
    },
  };
}
