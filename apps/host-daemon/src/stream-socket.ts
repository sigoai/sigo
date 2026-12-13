import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

import { accessSessionCookie, DeviceTrustRevoked } from "@sigo/access/server";
import { DEFAULT_MAX_STREAM_MESSAGE_BYTES, type StreamTunnelRoute } from "@sigo/relay/contract";

import { AccessUnavailable, type MaybeAsync } from "./access-authority.ts";
import { ownerAccess, type ApiCaller, type ApiOptions } from "./api-context.ts";
import { deviceAccess } from "./device-api.ts";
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
    denied = await channel.authorize(access, readUpgradeProof(url.searchParams.get("proof")));
  } catch (error) {
    if (socket.destroyed) return;
    if (error instanceof AccessUnavailable) return refuseUpgrade(socket, 503, "access_unavailable");
    socket.destroy();
    return;
  }
  if (socket.destroyed) return;
  denied ??= access.active() ? undefined : "session_required";
  if (denied)
    return refuseUpgrade(
      socket,
      denied === "session_required" ? 401 : denied === "invalid_proof" ? 403 : 400,
      denied,
    );

  const maxMessageBytes = channel.route.maxMessageBytes ?? DEFAULT_MAX_STREAM_MESSAGE_BYTES;
  if (options.delegate)
    return options.delegate(request, socket, head, channel, access, maxMessageBytes);
  acceptWebSocket(request, socket, head, channel.route.protocol, maxMessageBytes, (ws) =>
    channel.open(access, ws),
  );
  socket.resume();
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
