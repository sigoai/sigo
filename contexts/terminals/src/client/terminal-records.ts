import { createTraceId, encodeOpenHeader, METHOD_TERMINAL_RECORDS } from "@sigo/daemon-protocol";
import type { Session, Stream, StreamOptions } from "@sigo/secure-channel";

/** Build raw mux stream options for the revision-7 terminal records stream. */
export function terminalRecordsStreamOptions(
  options: Omit<StreamOptions, "metadata"> = { priority: "interactive-terminal" },
): StreamOptions {
  return {
    ...options,
    compressible: false,
    metadata: encodeOpenHeader({
      method: METHOD_TERMINAL_RECORDS,
      deadlineMs: 0,
      traceId: createTraceId(),
    }),
  };
}

/**
 * Opens a raw binary revision-7 terminal records mux stream on an established Secure channel or
 * local mux `Session`, wiring abort cancellation.
 */
export function openProtoTerminalRecordsStream(
  session: Pick<Session, "openStream">,
  options: Omit<StreamOptions, "metadata">,
  signal?: AbortSignal,
): Stream {
  signal?.throwIfAborted();
  const stream = session.openStream(terminalRecordsStreamOptions(options));
  const cancel = () => stream.reset();
  signal?.addEventListener("abort", cancel, { once: true });
  void stream.finished.then(() => signal?.removeEventListener("abort", cancel));
  return stream;
}
