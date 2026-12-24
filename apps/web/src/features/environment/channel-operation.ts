import {
  ChannelPendingTrust,
  ChannelRevoked,
  RelayCloseError,
  type ChannelManager,
} from "@sigo/relay/channel-client";
import { RELAY_V2_CLOSE } from "@sigo/relay/contract";
import type { Stream } from "@sigo/secure-channel";
import { terminalRecordsStreamOptions } from "@sigo/terminals/client";

import { LocalOwnerRequired, operationInput, type ChannelPortInput } from "./channel-port.ts";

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
  let pendingBytes = 0;
  let pendingMessages = 0;
  let sending = Promise.resolve();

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
        const bytes = value.slice().buffer;
        port.postMessage({ kind: "data", bytes }, [bytes]);
      })
      .catch(finish);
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
      pendingBytes + bytes.length > MAX_QUEUED_BYTES ||
      pendingMessages >= MAX_QUEUED_MESSAGES
    )
      return finish(new Error("Channel operation send queue exceeded."));
    pendingBytes += bytes.length;
    pendingMessages++;
    const live = stream;
    sending = sending
      .then(async () => {
        signal.throwIfAborted();
        await live.send(bytes);
      })
      .finally(() => {
        pendingBytes -= bytes.length;
        pendingMessages--;
      });
    void sending.catch(finish);
  });
  port.addEventListener("close", () => finish(undefined, false), { once: true });
  signal.addEventListener("abort", onAbort, { once: true });
  port.start();

  void (async () => {
    signal.throwIfAborted();
    stream = await manager.openRawStream(
      key,
      terminalRecordsStreamOptions({ priority: "interactive-terminal" }),
      signal,
    );
    signal.throwIfAborted();
    body = stream.messages[Symbol.asyncIterator]();
    port.postMessage({ kind: "open" });
  })().catch(finish);
}
