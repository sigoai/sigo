import {
  ChannelPendingTrust,
  ChannelRevoked,
  RelayCloseError,
  type ChannelManager,
} from "@sigo/relay/channel-client";
import { RELAY_V2_CLOSE } from "@sigo/relay/contract";
import type { Stream } from "@sigo/secure-channel";
import { terminalRecordsStreamOptions } from "@sigo/terminals/client";

import {
  epochNow,
  LocalOwnerRequired,
  operationInput,
  type ChannelPortInput,
} from "./channel-port.ts";

type TerminalRecordsCommand = Extract<ChannelPortInput, { kind: "terminal-records" }>;
const MAX_QUEUED_BYTES = 16 * 1024 * 1024;
const MAX_QUEUED_MESSAGES = 128;

/** Stable code for a channel failure, so pages can restore the typed gate error. */
export function failureCode(error: unknown) {
  if (error instanceof ChannelRevoked) return "revoked";
  if (error instanceof LocalOwnerRequired) return "local-owner-required";
  if (error instanceof ChannelPendingTrust) return "pending-approval";
  if (error instanceof RelayCloseError && error.code === RELAY_V2_CLOSE.environment_update_required)
    return "update-required";
  return "closed";
}

/** Refuse a stream with its reason first: the page may never see the peer port close. */
export function refuseTerminalRecords(peer: MessagePort, error: "hidden" | "closed"): void {
  peer.postMessage({ kind: "error", error }, []);
  peer.close();
}

/** Relay a pull-controlled revision-7 terminal records stream between the channel Worker and terminal Worker. */
export function serveTerminalRecords(
  manager: Pick<ChannelManager, "openRawStream">,
  key: string,
  input: TerminalRecordsCommand,
  port: MessagePort,
  ownerSignal: AbortSignal,
): void {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([ownerSignal, lifetime.signal]);
  let body: AsyncIterator<Uint8Array<ArrayBuffer>> | undefined;
  let stream: Stream | undefined;
  let pullWaiting = false;
  let finished = false;
  /** Records that wait for the message on its way. */
  const queue: Uint8Array<ArrayBuffer>[] = [];
  let queuedBytes = 0;
  let sending = false;
  let sentAt: number | undefined;

  function finish(error?: unknown, report = true) {
    if (finished) return;
    finished = true;
    signal.removeEventListener("abort", onAbort);
    lifetime.abort();
    stream?.reset();
    if (report)
      port.postMessage(error ? { kind: "error", error: failureCode(error) } : { kind: "end" });
    port.close();
  }

  function onAbort() {
    finish(signal.reason);
  }

  function pull() {
    if (pullWaiting || !body || finished) return;
    pullWaiting = true;
    void body
      .next()
      .then(({ done, value }) => {
        pullWaiting = false;
        if (finished) return;
        if (done) {
          finish();
          return;
        }
        const arrivedAt = epochNow();
        const bytes = value.slice().buffer;
        port.postMessage({ kind: "data", bytes, arrivedAt, ...(sentAt && { sentAt }) }, [bytes]);
      })
      .catch(finish);
  }

  /**
   * The stream takes one message for each round trip, and records need no message of their own. So
   * all that wait leave together: a slow network then delays keys by one round trip, not by one for
   * every record in front of them.
   */
  async function flush(live: Stream) {
    if (sending) return;
    sending = true;
    while (queue.length > 0) {
      signal.throwIfAborted();
      const message = takeMessage();
      sentAt = epochNow();
      await live.send(message);
      queuedBytes -= message.length;
    }
    sending = false;
  }

  function takeMessage(): Uint8Array<ArrayBuffer> {
    let length = 0;
    const tooLong = queue.findIndex((bytes) => (length += bytes.length) > input.maxMessageBytes);
    const taken = queue.splice(0, tooLong < 0 ? queue.length : tooLong);
    const message = new Uint8Array(taken.reduce((total, bytes) => total + bytes.length, 0));
    let offset = 0;
    for (const bytes of taken) {
      message.set(bytes, offset);
      offset += bytes.length;
    }
    return message;
  }

  port.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    const command = operationInput.safeParse(data);
    if (!command.success) return finish(new Error("Invalid channel operation message."));
    if (command.data.kind === "cancel") return finish(undefined, false);
    if (command.data.kind === "pull") return pull();
    if (command.data.kind !== "send" || !stream) return;
    const bytes = new Uint8Array(command.data.bytes);
    if (
      bytes.length > input.maxMessageBytes ||
      queuedBytes + bytes.length > MAX_QUEUED_BYTES ||
      queue.length >= MAX_QUEUED_MESSAGES
    )
      return finish(new Error("Channel operation send queue exceeded."));
    queuedBytes += bytes.length;
    queue.push(bytes);
    void flush(stream).catch(finish);
  });
  port.addEventListener("close", () => finish(undefined, false), { once: true });
  signal.addEventListener("abort", onAbort, { once: true });
  port.start();

  void (async () => {
    signal.throwIfAborted();
    const opened = await manager.openRawStream(
      key,
      terminalRecordsStreamOptions({ priority: "interactive-terminal" }),
      signal,
    );
    if (finished) {
      opened.reset();
      return;
    }
    stream = opened;
    body = stream.messages[Symbol.asyncIterator]();
    port.postMessage({ kind: "open" });
  })().catch(finish);
}
