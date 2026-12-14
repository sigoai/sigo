// WebSocket connection admission, generation verification, and duplicate-session cleanup for BaseCollabRoom.
import type { Connection, ConnectionContext } from "partyserver";

import {
  COLLAB_HANDOFF_HEADER,
  hasSubprotocol,
  parseRequestedGeneration,
  readConnectionState,
  type CollabAdmissionResult,
  type CollabConnectionState,
  type CollabMemberRole,
  type CollabRoomIdentity,
} from "./room-support.ts";
import {
  COLLAB_ROOM_PROTOCOL,
  COLLAB_STALE_GENERATION_CLOSE_CODE,
  type CollabWireMessage,
} from "./schema.ts";

export interface RoomFetchHost {
  readonly pendingHandoffs: Map<string, CollabConnectionState>;
  resolveIdentity(): CollabRoomIdentity | null;
  authenticateRequest(request: Request): Promise<string | null>;
  admitMember(identity: CollabRoomIdentity, accountId: string): Promise<CollabAdmissionResult>;
  registerRoomWithWorkspace(identity: CollabRoomIdentity, generation: number): Promise<void>;
  setRoomOpenState(identity: CollabRoomIdentity, open: boolean): Promise<void>;
  getStoredGeneration(): number;
  setPendingSeedMarkdownIfUnset(seedMarkdown: string | null): void;
  setPendingSeedTitleIfUnset?: ((seedTitle: string | null) => void) | undefined;
  forwardFetch(request: Request): Promise<Response>;
}

/** Authenticates, admits, registers, and creates a one-time handoff for a WebSocket upgrade. */
export async function handleRoomFetch(host: RoomFetchHost, request: Request): Promise<Response> {
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    return new Response(null, { status: 426 });
  }

  const identity = host.resolveIdentity();
  if (!identity) {
    return new Response(null, { status: 404 });
  }

  const accountId = await host.authenticateRequest(request);
  if (!accountId) {
    return new Response(null, { status: 401 });
  }

  const admission = await host.admitMember(identity, accountId);
  if (!admission.allowed) {
    return new Response(null, { status: 404 });
  }

  await host.registerRoomWithWorkspace(identity, host.getStoredGeneration());
  host.setPendingSeedMarkdownIfUnset(admission.seedMarkdown);
  host.setPendingSeedTitleIfUnset?.(admission.seedTitle ?? null);

  const requestUrl = new URL(request.url);
  const rawClientSessionId = requestUrl.searchParams.get("client")?.trim();
  const clientSessionId =
    rawClientSessionId && rawClientSessionId.length <= 128 ? rawClientSessionId : undefined;
  const requestedGeneration = parseRequestedGeneration(requestUrl.searchParams.get("generation"));

  const handoffId = crypto.randomUUID();
  const displayName = admission.displayName?.trim() || null;
  host.pendingHandoffs.set(handoffId, {
    accountId,
    role: admission.role,
    ...(displayName !== null && { displayName }),
    ...(clientSessionId !== undefined && { clientSessionId }),
    ...(requestedGeneration !== undefined && { requestedGeneration }),
  });
  const headers = new Headers(request.headers);
  headers.set(COLLAB_HANDOFF_HEADER, handoffId);

  try {
    const response = await host.forwardFetch(new Request(request, { headers }));
    if (response.status === 101 && response.webSocket) {
      await host.setRoomOpenState(identity, true);
      if (hasSubprotocol(request, COLLAB_ROOM_PROTOCOL)) {
        return new Response(null, {
          status: 101,
          webSocket: response.webSocket,
          headers: { "Sec-WebSocket-Protocol": COLLAB_ROOM_PROTOCOL },
        });
      }
    }
    return response;
  } finally {
    host.pendingHandoffs.delete(handoffId);
  }
}

export interface RoomConnectHost {
  readonly pendingHandoffs: Map<string, CollabConnectionState>;
  currentGeneration(): number;
  getConnections(): Iterable<Connection>;
  sendWireMessage(connection: Connection, message: CollabWireMessage): void;
}

/**
 * Validates the fetch-to-connect handoff and room generation on WebSocket open.
 * Returns `true` when the connection is admitted to `super.onConnect()`, or `false` if rejected.
 */
export function admitRoomConnection(
  host: RoomConnectHost,
  connection: Connection,
  ctx: ConnectionContext,
): boolean {
  const handoffId = ctx.request.headers.get(COLLAB_HANDOFF_HEADER);
  const handoff = handoffId ? host.pendingHandoffs.get(handoffId) : undefined;
  if (handoffId) host.pendingHandoffs.delete(handoffId);
  if (!handoff) {
    connection.close(1008, "unauthorized");
    return false;
  }

  const currentGeneration = host.currentGeneration();
  if (
    handoff.requestedGeneration !== undefined &&
    handoff.requestedGeneration !== currentGeneration
  ) {
    connection.setState((prev: unknown) => ({
      ...(typeof prev === "object" && prev !== null ? prev : {}),
      accountId: handoff.accountId,
      role: handoff.role,
      generation: handoff.requestedGeneration,
      staleGeneration: true,
      ...(handoff.displayName !== undefined && { displayName: handoff.displayName }),
      ...(handoff.clientSessionId !== undefined && { clientSessionId: handoff.clientSessionId }),
    }));
    host.sendWireMessage(connection, {
      type: "error",
      code: "stale_generation",
      message: "Room generation mismatch; reconnect required.",
      generation: currentGeneration,
    });
    try {
      connection.close(COLLAB_STALE_GENERATION_CLOSE_CODE, "stale_generation");
    } catch {
      // Ignore close errors on already-closing sockets.
    }
    return false;
  }

  connection.setState((prev: unknown) => ({
    ...(typeof prev === "object" && prev !== null ? prev : {}),
    accountId: handoff.accountId,
    role: handoff.role,
    generation: currentGeneration,
    staleGeneration: false,
    ...(handoff.displayName !== undefined && { displayName: handoff.displayName }),
    ...(handoff.clientSessionId !== undefined && { clientSessionId: handoff.clientSessionId }),
  }));

  // Close any stale half-open socket left behind when the same client session reconnected after a network drop.
  if (handoff.clientSessionId !== undefined) {
    for (const existing of host.getConnections()) {
      if (existing.id === connection.id) continue;
      const existingState = readConnectionState(existing);
      if (
        existingState &&
        existingState.accountId === handoff.accountId &&
        existingState.clientSessionId === handoff.clientSessionId
      ) {
        try {
          existing.close(1000, "reconnected");
        } catch {
          // Ignore close errors on already-closing sockets.
        }
      }
    }
  }

  host.sendWireMessage(connection, {
    type: "generation",
    generation: currentGeneration,
  });
  return true;
}

export function disconnectRoomMemberSockets(
  connections: Iterable<Connection>,
  accountId: string,
  reason: string,
): number {
  let closed = 0;
  for (const conn of connections) {
    const state = readConnectionState(conn);
    if (!state || state.accountId !== accountId) continue;
    try {
      conn.close(4403, reason);
      closed += 1;
    } catch {
      // Ignore close errors on sockets already closing.
    }
  }
  return closed;
}

export function updateRoomMemberRoleSockets(
  connections: Iterable<Connection>,
  accountId: string,
  nextRole: CollabMemberRole,
  sendWireMessage: (connection: Connection, message: CollabWireMessage) => void,
): number {
  let updated = 0;
  for (const conn of connections) {
    const state = readConnectionState(conn);
    if (!state || state.accountId !== accountId) continue;
    const entityDeleted = state.entityDeleted === true;
    conn.setState((prev: unknown) => ({
      ...(typeof prev === "object" && prev !== null ? prev : {}),
      accountId,
      role: nextRole,
    }));
    sendWireMessage(conn, {
      type: "role_changed",
      readOnly: nextRole === "guest" || entityDeleted,
    });
    updated += 1;
  }
  return updated;
}

/**
 * Transitions every open socket in a room into or out of soft-deleted read-only mode
 * WITHOUT closing sockets with `4404` so an undo or restore resumes live editing seamlessly.
 */
export function setRoomEntityDeletedSockets(
  connections: Iterable<Connection>,
  deleted: boolean,
  sendWireMessage: (connection: Connection, message: CollabWireMessage) => void,
): number {
  let updated = 0;
  for (const conn of connections) {
    const state = readConnectionState(conn);
    if (!state) continue;
    conn.setState((prev: unknown) => ({
      ...(typeof prev === "object" && prev !== null ? prev : {}),
      entityDeleted: deleted,
    }));
    sendWireMessage(conn, {
      type: "access_changed",
      readOnly: deleted || state.role === "guest",
      reason: deleted ? "deleted" : "restored",
    });
    updated += 1;
  }
  return updated;
}

export function closeAllRoomSockets(
  connections: Iterable<Connection>,
  code: number,
  reason: string,
): number {
  let closed = 0;
  for (const conn of connections) {
    try {
      conn.close(code, reason);
      closed += 1;
    } catch {
      // Ignore close errors on sockets already closing.
    }
  }
  return closed;
}
