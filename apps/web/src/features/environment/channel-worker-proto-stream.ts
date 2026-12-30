import type { ChannelManager } from "@sigo/relay/channel-client";
import type { Stream } from "@sigo/secure-channel";

import { failureCode } from "./channel-operation.ts";

type Bytes = Uint8Array<ArrayBuffer>;

interface ProtoStreamCommand {
  readonly kind: "proto-stream";
  readonly priority: Parameters<ChannelManager["openRawStream"]>[1]["priority"];
  readonly compressible?: boolean | undefined;
  readonly metadata?: readonly number[] | undefined;
}

/** Report a stream the Worker cannot serve now, for example from a hidden or detached tab. */
export function refuseProtoStream(peer: MessagePort): void {
  peer.postMessage(
    { type: "error", message: "The Environment channel closed.", code: "closed", unsent: true },
    [],
  );
  peer.close();
}

/** Relay one raw Protobuf mux stream from the channel Worker over a dedicated MessagePort. */
export function serveProtoStream(
  manager: Pick<ChannelManager, "openRawStream">,
  key: string,
  command: ProtoStreamCommand,
  peer: MessagePort,
  signal: AbortSignal,
): void {
  const opening = new AbortController();
  let stream: Stream | undefined;
  let ended = false;
  let closing = false;
  let acknowledged = false;
  let sendChain = Promise.resolve();
  const pending: Bytes[] = [];

  function finish(error?: unknown): void {
    if (ended) return;
    ended = true;
    signal.removeEventListener("abort", onAbort);
    if (!stream) opening.abort();
    else if (!signal.aborted) stream.reset();
    try {
      const message =
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : "Environment stream failed.";
      const payload = error
        ? { type: "error", message, code: failureCode(error), unsent: !acknowledged }
        : { type: "finished" };
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated MessagePort channel takes no targetOrigin argument.
      peer.postMessage(payload);
    } catch {
      // Port already closed.
    }
    peer.close();
  }

  function onAbort(): void {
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
    const live = stream;
    sendChain = sendChain
      .then(() => {
        if (ended) return;
        if (!acknowledged) {
          acknowledged = true;
          // Acknowledge before sending so a lost channel never makes a sent write look unsent.
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated MessagePort channel takes no targetOrigin argument.
          peer.postMessage({ type: "sent" });
        }
        return live.send(copy);
      })
      .catch((error: unknown) => finish(error));
  }

  function closeStream(live: Stream): void {
    sendChain = sendChain.then(() => {
      if (!ended) live.close();
    });
  }

  peer.addEventListener("message", (event: MessageEvent<unknown>) => {
    const data = event.data;
    if (typeof data !== "object" || data === null || !("type" in data)) return;
    if (data.type === "send" && "bytes" in data && data.bytes instanceof Uint8Array) {
      sendBytes(data.bytes);
    } else if (data.type === "close") {
      closing = true;
      if (stream) closeStream(stream);
    } else if (data.type === "reset") {
      finish();
    }
  });
  peer.addEventListener("close", () => finish(), { once: true });
  peer.start();

  void manager
    .openRawStream(
      key,
      {
        priority: command.priority,
        ...(command.compressible !== undefined && { compressible: command.compressible }),
        ...(command.metadata && { metadata: new Uint8Array(Array.from(command.metadata)) }),
      },
      AbortSignal.any([signal, opening.signal]),
    )
    .then(async (opened) => {
      if (ended) {
        opened.reset();
        return;
      }
      stream = opened;
      for (const bytes of pending.splice(0)) sendBytes(bytes);
      if (closing) closeStream(opened);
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
