import { CONVERSATIONS_CHANNEL_PATH } from "@sigo/conversations/contract";
import { FILES_CHANNEL_PATH } from "@sigo/files/contract";
import {
  ChannelPendingTrust,
  ChannelRevoked,
  RelayCloseError,
  type ChannelManager,
  type ChannelRead,
} from "@sigo/relay/channel-client";
import { RELAY_V2_CLOSE } from "@sigo/relay/contract";

import { LocalOwnerRequired, operationInput, type ChannelPortInput } from "./channel-port.ts";

type Operation = Extract<ChannelPortInput, { kind: "request" | "upgrade" }>;
type Upgrade = Awaited<ReturnType<ChannelManager["openStream"]>>;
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

export function serveChannelOperation(
  manager: ChannelManager,
  key: string,
  input: Operation,
  port: MessagePort,
  ownerSignal: AbortSignal,
): void {
  const lifetime = new AbortController();
  const signal = AbortSignal.any([ownerSignal, lifetime.signal]);
  let body: AsyncIterator<Uint8Array<ArrayBuffer>> | undefined;
  let upgrade: Upgrade | undefined;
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
    upgrade?.reset();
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
    if (command.data.kind !== "send" || !upgrade || input.kind !== "upgrade") return;
    const bytes = new Uint8Array(command.data.bytes);
    if (
      bytes.length > input.maxMessageBytes ||
      pendingBytes + bytes.length > MAX_QUEUED_BYTES ||
      pendingMessages >= MAX_QUEUED_MESSAGES
    )
      return finish(new Error("Channel operation send queue exceeded."));
    pendingBytes += bytes.length;
    pendingMessages++;
    const stream = upgrade;
    sending = sending
      .then(async () => {
        signal.throwIfAborted();
        await stream.send(bytes);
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
    let opened: ChannelRead;
    if (input.kind === "request") {
      opened = await manager.openRequest(key, input.path, input.body, {
        signal,
        beforeSend() {
          port.postMessage({ kind: "sent" });
        },
        priority: input.priority,
        compressible: input.priority === "metadata",
      });
    } else {
      const result = await manager.openUpgrade(
        key,
        input.path,
        {
          priority: input.priority,
          compressible:
            input.path === FILES_CHANNEL_PATH || input.path === CONVERSATIONS_CHANNEL_PATH,
        },
        signal,
      );
      upgrade = result.stream;
      opened = result.opened;
    }
    signal.throwIfAborted();
    body = opened.body[Symbol.asyncIterator]();
    port.postMessage({ kind: "head", ...opened.head });
  })().catch(finish);
}
