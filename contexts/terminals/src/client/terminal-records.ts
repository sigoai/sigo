import { createTraceId, encodeOpenHeader, METHOD_TERMINAL_RECORDS } from "@sigo/daemon-protocol";
import type { Session, Stream, StreamOptions } from "@sigo/secure-channel";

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
