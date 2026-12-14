import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import { DeviceTrustRevoked } from "@sigo/access/server";
import { DEFAULT_MAX_STREAM_MESSAGE_BYTES, type StreamRoute } from "@sigo/relay/contract";
import type { Stream } from "@sigo/secure-channel";
import { TERMINAL_RECORDS_PROTOCOL } from "@sigo/terminals/contract";

import { AccessUnavailable, type MaybeAsync } from "./access-authority.ts";
import {
  ownerAccess,
  type ApiOptions,
  type ChannelCaller,
  type OwnerCaller,
} from "./api-context.ts";
import { ChannelResponse } from "./channel-io.ts";
import { channelAccess } from "./device-api.ts";
import { reject } from "./http-io.ts";
import {
  acceptWebSocket,
  offeredProtocols,
  refuseUpgrade,
  upgradeRefusal,
  type BinaryWebSocket,
  type WebSocketHandlers,
} from "./websocket-server.ts";
import type { WorkbenchAccess } from "./workbench.ts";

// Generic binary WebSocket upgrade router on Host daemon's local listener (ADR-0028, ADR-0038, SIGO-419):
// dispatches registered streaming channels by path and subprotocol using the same Host/Origin, caller identity,
// and Access authorization checks as the HTTP API. Secure channel clients use the same channel registrations.

export interface StreamChannelRegistration {
  /** Shared path, subprotocol, content-type, and size limit metadata. */
  readonly route: StreamRoute;
  /** Error code returned on HTTP 426 when the client does not offer `route.protocol`. */
  readonly protocolMismatchError?: string;
  /** Authorizes the upgrade caller; returns a stable error code to refuse or undefined to accept. */
  authorize(access: WorkbenchAccess, proof: unknown): MaybeAsync<string | undefined>;
  /** Attaches channel handlers to the accepted binary WebSocket. */
  open(access: WorkbenchAccess, socket: BinaryWebSocket): WebSocketHandlers;
}

export interface StreamUpgradeOptions {
  readonly delegate?: StreamTransport | undefined;
  readonly api: Pick<ApiOptions, "watchCore">;
  /** Host / Origin rules on the local listener (`loopbackRefusal` invoked as a non-GET request). */
  refusal(request: IncomingMessage): string | undefined;
  /** Identifies the Local owner using the loopback session cookie. */
  caller(request: IncomingMessage): OwnerCaller | undefined;
}

export type StreamTransport = (
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  channel: StreamChannelRegistration,
  access: WorkbenchAccess,
  maxMessageBytes: number,
) => void;

/** Standard `observe`-purpose authorization for streaming channels (terminal data channel, Files channel). */
export function authorizeObserveUpgrade(
  access: WorkbenchAccess,
  proof: unknown,
): MaybeAsync<"session_required" | "invalid_request" | "invalid_proof" | undefined> {
  if (!access.active()) return "session_required";
  return access.authorize("observe", proof);
}

/** End reason sent to a streaming channel's client when its access lifetime is aborted (Files and Chat channels). */
export function lostChannelReason(
  access: WorkbenchAccess,
  lifetime: AbortSignal,
  shuttingDown: (() => boolean) | undefined,
): "shutdown" | "access_revoked" | "session_ended" | "core_changed" {
  if (shuttingDown?.()) return "shutdown";
  if (lifetime.reason instanceof DeviceTrustRevoked) return "access_revoked";
  return access.active() ? "core_changed" : "session_ended";
}

/** Local listener `upgrade` router; unregistered paths always return 404. */
export async function handleStreamUpgrade(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  channels: readonly StreamChannelRegistration[],
  options: StreamUpgradeOptions,
): Promise<void> {
  socket.on("error", () => socket.destroy());
  socket.once("end", () => socket.destroy());
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  const channel = channels.find((candidate) => candidate.route.path === url.pathname);
  if (!channel) return refuseUpgrade(socket, 404, "not_found");
  const invalid = upgradeRefusal(request);
  if (invalid) return refuseUpgrade(socket, 400, invalid);
  const refusal = options.refusal(request);
  if (refusal) return refuseUpgrade(socket, 403, refusal);
  const caller = options.caller(request);
  if (!caller) return refuseUpgrade(socket, 403, "local_owner_required");
  if (!offeredProtocols(request).includes(channel.route.protocol))
    return refuseUpgrade(socket, 426, channel.protocolMismatchError ?? "stream_protocol_mismatch");

  const access = ownerAccess(caller, options.api);
  socket.pause();
  let denied: string | undefined;
  try {
    denied = await authorizeChannel(channel, access);
  } catch (error) {
    if (socket.destroyed) return;
    if (error instanceof AccessUnavailable) return refuseUpgrade(socket, 503, "access_unavailable");
    socket.destroy();
    return;
  }
  if (socket.destroyed) return;
  if (denied) return refuseUpgrade(socket, deniedStatus(denied), denied);

  const maxMessageBytes = channel.route.maxMessageBytes ?? DEFAULT_MAX_STREAM_MESSAGE_BYTES;
  if (options.delegate)
    return options.delegate(request, socket, head, channel, access, maxMessageBytes);
  acceptWebSocket(request, socket, head, channel.route.protocol, maxMessageBytes, (ws) =>
    channel.open(access, ws),
  );
  socket.resume();
}

async function authorizeChannel(
  channel: StreamChannelRegistration,
  access: WorkbenchAccess,
  proof?: unknown,
): Promise<string | undefined> {
  return (
    (await channel.authorize(access, proof)) ?? (access.active() ? undefined : "session_required")
  );
}

function deniedStatus(error: string): number {
  return error === "session_required" ? 401 : error === "invalid_proof" ? 403 : 400;
}

export function channelUpgradeLimit(
  path: string,
  channels: readonly StreamChannelRegistration[],
): number {
  const channel = channels.find((candidate) => candidate.route.path === path);
  if (!channel) return 0;
  return channel.route.maxMessageBytes ?? DEFAULT_MAX_STREAM_MESSAGE_BYTES;
}

export async function handleChannelUpgrade(
  path: string,
  stream: Stream,
  caller: ChannelCaller | OwnerCaller,
  channels: readonly StreamChannelRegistration[],
  options: Pick<ApiOptions, "watchCore">,
): Promise<void> {
  const lifetime =
    caller.kind === "channel" ? AbortSignal.any([caller.lifetime, stream.signal]) : stream.signal;
  const response = new ChannelResponse(stream, lifetime);
  const channel = channels.find((candidate) => candidate.route.path === path);
  if (!channel || !caller.active()) {
    reject(response, channel ? 401 : 404, channel ? "session_required" : "not_found");
    return response.finished();
  }
  const active = () => !lifetime.aborted && caller.active();
  const access =
    caller.kind === "owner"
      ? ownerAccess({ ...caller, active }, options)
      : channelAccess({ ...caller, active }, options);
  const denied = await authorizeChannel(channel, access);
  if (denied) {
    reject(response, deniedStatus(denied), denied);
    return response.finished();
  }
  const terminal = channel.route.protocol === TERMINAL_RECORDS_PROTOCOL;
  if (stream.options.compressible && terminal) {
    reject(response, 400, "terminal_compression_unsupported");
    return response.finished();
  }
  const maxMessageBytes = channel.route.maxMessageBytes ?? DEFAULT_MAX_STREAM_MESSAGE_BYTES;
  const maxPendingBytes = channel.route.maxPendingDownstreamBytes ?? 2 * 1024 * 1024;
  const maxPendingFrames = 128;
  response.writeHead(200, { "Content-Type": channel.route.contentType });
  const headSent = response.finished();
  interface QueuedFrame {
    readonly frame: Uint8Array<ArrayBuffer>;
    readonly background: boolean;
  }
  const urgentQueue: QueuedFrame[] = [];
  const backgroundQueue: QueuedFrame[] = [];
  const drainWaiters: (() => void)[] = [];
  let pendingBytes = 0;
  let pendingFrames = 0;
  let pendingBackgroundFrames = 0;
  let headReady = false;
  let pumping = false;
  let closing = false;
  let closeCode: number | undefined;
  let failed = false;

  function resolveDrainWaiters(): void {
    for (const resolve of drainWaiters.splice(0)) resolve();
  }

  function finishDrainIfIdle(): void {
    if (!headReady || pumping || urgentQueue.length > 0 || backgroundQueue.length > 0) return;
    resolveDrainWaiters();
    if (closing && !failed && closeCode === 1000) stream.close();
  }

  function kickPump(): void {
    if (!headReady || pumping || failed) return;
    if (urgentQueue.length === 0 && backgroundQueue.length === 0) {
      finishDrainIfIdle();
      return;
    }
    pumping = true;
    void (async () => {
      try {
        for (;;) {
          if (failed) break;
          // Always transmit urgent terminal frames (input_receipt, control, focused echo) ahead of queued background bulk output.
          const next = urgentQueue.shift() ?? backgroundQueue.shift();
          if (!next) break;
          try {
            await stream.send(next.frame, next.background);
          } finally {
            pendingBytes -= next.frame.length;
            pendingFrames--;
            if (next.background) pendingBackgroundFrames--;
          }
        }
      } catch {
        failed = true;
        urgentQueue.length = 0;
        backgroundQueue.length = 0;
        pendingBytes = 0;
        pendingFrames = 0;
        pendingBackgroundFrames = 0;
        stream.reset();
        resolveDrainWaiters();
      } finally {
        pumping = false;
        finishDrainIfIdle();
      }
    })();
  }

  void headSent.then(
    () => {
      headReady = true;
      kickPump();
    },
    () => {
      failed = true;
      urgentQueue.length = 0;
      backgroundQueue.length = 0;
      pendingBytes = 0;
      pendingFrames = 0;
      pendingBackgroundFrames = 0;
      stream.reset();
      resolveDrainWaiters();
    },
  );

  const socket: BinaryWebSocket = {
    get closed() {
      return closing || failed || lifetime.aborted;
    },
    send(bytes, backgroundTerminal, barrier) {
      if (socket.closed) return 0;
      if (
        bytes.length > maxMessageBytes ||
        pendingBytes + bytes.length > maxPendingBytes ||
        pendingFrames >= maxPendingFrames
      ) {
        failed = true;
        urgentQueue.length = 0;
        backgroundQueue.length = 0;
        stream.reset();
        resolveDrainWaiters();
        return 0;
      }
      const isBackground = Boolean(terminal && backgroundTerminal);
      pendingBytes += bytes.length;
      pendingFrames++;
      if (isBackground) pendingBackgroundFrames++;
      const entry: QueuedFrame = { frame: Uint8Array.from(bytes), background: isBackground };
      if (isBackground) {
        backgroundQueue.push(entry);
      } else {
        // Ordering barriers (`size`, `unmounted`, `end`) drain already-queued background output ahead of themselves.
        if (terminal && barrier && backgroundQueue.length > 0) {
          urgentQueue.push(...backgroundQueue.splice(0));
        }
        urgentQueue.push(entry);
      }
      kickPump();
      // Each mux message needs a consumption receipt. Charge one in-flight background bulk frame at 64 KiB
      // so the terminal scheduler keeps at most one bulk message queued behind stop-and-wait flow control.
      return terminal
        ? Math.max(pendingBytes, pendingBackgroundFrames * 64 * 1024, pendingFrames * 16 * 1024)
        : pendingBytes;
    },
    drained() {
      if (
        failed ||
        (headReady && !pumping && urgentQueue.length === 0 && backgroundQueue.length === 0)
      ) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => drainWaiters.push(resolve));
    },
    close(code) {
      if (closing) return;
      closing = true;
      closeCode = code;
      if (code !== 1000) {
        failed = true;
        urgentQueue.length = 0;
        backgroundQueue.length = 0;
        stream.reset();
        resolveDrainWaiters();
      } else {
        finishDrainIfIdle();
      }
    },
  };
  const handlers = channel.open(access, socket);
  let released = false;
  const close = () => {
    if (released) return;
    released = true;
    handlers.close();
  };
  lifetime.addEventListener("abort", close, { once: true });
  try {
    for await (const frame of stream.messages) {
      if (socket.closed) break;
      if (frame.length > maxMessageBytes) return stream.reset();
      handlers.message(frame);
    }
    socket.close(1000, "");
    await socket.drained();
  } finally {
    lifetime.removeEventListener("abort", close);
    close();
  }
}
