import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import { accessSessionCookie, DeviceTrustRevoked } from "@sigo/access/server";
import { DEFAULT_MAX_STREAM_MESSAGE_BYTES, type StreamTunnelRoute } from "@sigo/relay/contract";
import type { Stream } from "@sigo/secure-channel";
import { TERMINAL_RECORDS_PROTOCOL } from "@sigo/terminals/contract";

import { AccessUnavailable, type MaybeAsync } from "./access-authority.ts";
import {
  ownerAccess,
  type ApiCaller,
  type ApiOptions,
  type ChannelCaller,
  type OwnerCaller,
} from "./api-context.ts";
import { ChannelResponse } from "./channel-io.ts";
import { channelAccess, deviceAccess } from "./device-api.ts";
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
// and Access authorization checks as the HTTP API. Both loopback clients and the Relay stream bridge connect here.

export interface StreamChannelRegistration {
  /** Shared path, subprotocol, content-type, and size limit metadata (also registered on `runRelayConnector`). */
  readonly route: StreamTunnelRoute;
  /** Error code returned on HTTP 426 when the client does not offer `route.protocol`. */
  readonly protocolMismatchError?: string;
  /** Authorizes the upgrade caller; returns a stable error code to refuse or undefined to accept. */
  authorize(access: WorkbenchAccess, proof: unknown): MaybeAsync<string | undefined>;
  /** Attaches channel handlers to the accepted binary WebSocket. */
  open(access: WorkbenchAccess, socket: BinaryWebSocket): WebSocketHandlers;
}

export interface StreamUpgradeOptions {
  readonly delegate?: StreamTransport | undefined;
  readonly api: Pick<ApiOptions, "access" | "watchCore" | "origin">;
  /** Host / Origin rules on the local listener (`loopbackRefusal` invoked as a non-GET request). */
  refusal(request: IncomingMessage): string | undefined;
  /** Identifies the caller: Trusted device if arriving via Relay tunnel, otherwise Local owner cookie; undefined if neither. */
  caller(request: IncomingMessage): ApiCaller | undefined;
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

  const access =
    caller.kind === "owner"
      ? ownerAccess(caller, options.api)
      : deviceAccess({
          options: options.api,
          session: accessSessionCookie(options.api.origin).read(request.headers.cookie),
        });
  // Pause the front socket during proof IPC. Recheck the session before handing it to Streams.
  socket.pause();
  let denied: string | undefined;
  try {
    denied = await authorizeChannel(
      channel,
      access,
      readUpgradeProof(url.searchParams.get("proof")),
    );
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
  let pending = response.finished();
  let pendingBytes = 0;
  let pendingFrames = 0;
  let closing = false;
  const socket: BinaryWebSocket = {
    get closed() {
      return closing || lifetime.aborted;
    },
    send(bytes) {
      if (socket.closed) return 0;
      if (
        bytes.length > maxMessageBytes ||
        pendingBytes + bytes.length > maxPendingBytes ||
        pendingFrames >= maxPendingFrames
      ) {
        stream.reset();
        return 0;
      }
      pendingBytes += bytes.length;
      pendingFrames++;
      const frame = Uint8Array.from(bytes);
      pending = pending
        .then(() => stream.send(frame))
        .finally(() => {
          pendingBytes -= frame.length;
          pendingFrames--;
        });
      void pending.catch(() => stream.reset());
      // Each mux message needs a consumption receipt. Charge small terminal records for that
      // queue entry so the terminal scheduler reaches its watermarks before the hard frame cap.
      return terminal ? Math.max(pendingBytes, pendingFrames * 16 * 1024) : pendingBytes;
    },
    drained: () => pending.catch(() => undefined),
    close(code) {
      if (closing) return;
      closing = true;
      if (code !== 1000) stream.reset();
      else
        void pending.then(
          () => stream.close(),
          () => stream.reset(),
        );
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
    await pending;
  } finally {
    lifetime.removeEventListener("abort", close);
    close();
  }
}

/** Proof in query string: base64url-encoded JSON; invalid values are treated as missing (Access returns invalid_request). */
export function readUpgradeProof(value: string | null): unknown {
  if (!value) return undefined;
  try {
    return JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
}
