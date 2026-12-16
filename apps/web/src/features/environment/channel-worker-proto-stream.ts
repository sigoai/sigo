import type { ChannelManager } from "@sigo/relay/channel-client";
import type { Stream } from "@sigo/secure-channel";

type Bytes = Uint8Array<ArrayBuffer>;

interface ProtoStreamCommand {
  readonly kind: "proto-stream";
  readonly priority: Parameters<ChannelManager["openRawStream"]>[1]["priority"];
  readonly compressible?: boolean | undefined;
  readonly metadata?: readonly number[] | undefined;
}

/** Relay one raw Protobuf mux stream from the channel Worker over a dedicated MessagePort. */
export function serveProtoStream(
  manager: ChannelManager,
  key: string,
  command: ProtoStreamCommand,
  peer: MessagePort,
  signal: AbortSignal,
): void {
  let stream: Stream | undefined;
  let ended = false;
  let closing = false;
  let reset = false;
  let sendChain = Promise.resolve();
  const pending: Bytes[] = [];

  function finish(error?: unknown): void {
    if (ended) return;
    ended = true;
    signal.removeEventListener("abort", onAbort);
    if (stream && !reset) stream.reset();
    try {
      const message =
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : "Environment stream failed.";
      const payload = error ? { type: "error", message } : { type: "finished" };
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated MessagePort channel takes no targetOrigin argument.
      peer.postMessage(payload);
    } catch {
      // Port already closed.
    }
    peer.close();
  }

  function onAbort(): void {
    reset = true;
    finish(new Error("Environment channel closed."));
  }

  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) {
    onAbort();
    return;
  }

  function sendBytes(bytes: Uint8Array): void {
    const copy = new Uint8Array(bytes);
    if (!stream) {
      pending.push(copy);
      return;
    }
    sendChain = sendChain.then(() => stream!.send(copy)).catch((error: unknown) => finish(error));
  }

  peer.addEventListener("message", (event: MessageEvent<unknown>) => {
    const data = event.data;
    if (typeof data !== "object" || data === null || !("type" in data)) return;
    if (data.type === "send" && "bytes" in data && data.bytes instanceof Uint8Array) {
      sendBytes(data.bytes);
    } else if (data.type === "close") {
      closing = true;
      if (stream)
        sendChain = sendChain
          .then(() => {
            if (!reset) stream?.close();
          })
          .catch((error: unknown) => finish(error));
    } else if (data.type === "reset") {
      reset = true;
      stream?.reset();
      finish();
    }
  });
  peer.start();

  void manager
    .openRawStream(
      key,
      {
        priority: command.priority,
        ...(command.compressible !== undefined && { compressible: command.compressible }),
        ...(command.metadata && { metadata: new Uint8Array(Array.from(command.metadata)) }),
      },
      signal,
    )
    .then(async (opened) => {
      if (ended || reset) {
        opened.reset();
        return;
      }
      stream = opened;
      for (const bytes of pending.splice(0)) await opened.send(bytes);
      if (closing) opened.close();
      try {
        for await (const chunk of opened.messages) {
          if (ended) break;
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated MessagePort channel takes no targetOrigin argument.
          peer.postMessage({ type: "data", bytes: new Uint8Array(chunk) });
        }
      } catch (error: unknown) {
        finish(error);
        return;
      }
      finish();
    })
    .catch((error: unknown) => finish(error));
}
