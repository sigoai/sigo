// Shared constants, connection state, and wire helpers for the BaseCollabRoom Durable Object (room.ts).
import type { DurableObjectSqliteStorage } from "@sigo/sqlite-store";
import type { Connection, WSMessage } from "partyserver";
import { z } from "zod";

import type {
  CollabBodyKind,
  CollabEntityType,
  CollabMentionReference,
  CollabRevisionSummary,
} from "./schema.ts";

export const MESSAGE_SYNC = 0;
export const WS_READY_STATE_CONNECTING = 0;
export const WS_READY_STATE_OPEN = 1;
export const COLLAB_HANDOFF_HEADER = "x-sigo-collab-handoff";

export type CollabMemberRole = "owner" | "member" | "guest";

export type CollabAdmissionResult =
  | {
      readonly allowed: true;
      readonly role: CollabMemberRole;
      readonly displayName?: string | null | undefined;
      readonly seedMarkdown: string | null;
      readonly seedTitle?: string | null | undefined;
    }
  | {
      readonly allowed: false;
      readonly reason: string;
    };

export interface CollabBodySettledPayload {
  readonly markdown: string;
  readonly title?: string | undefined;
  readonly plainText?: string | undefined;
  readonly blockCount?: number | undefined;
  readonly wordCount?: number | undefined;
  readonly lastEditedBy?: string | null | undefined;
  readonly lastEditedAt?: number | null | undefined;
  readonly attachmentIds?: readonly string[] | undefined;
  readonly mentions?: readonly CollabMentionReference[] | undefined;
}

export interface CollabRoomIdentity {
  readonly workspaceId: string;
  readonly roomId: string;
  readonly entityType: CollabEntityType;
  readonly bodyKind: CollabBodyKind;
  readonly entityId: string;
}

export type RestoreCollabRevisionResult =
  | {
      readonly ok: true;
      readonly revision: CollabRevisionSummary;
      readonly markdown: string;
    }
  | {
      readonly ok: false;
      readonly code: "not_found" | "size_limit_exceeded" | "invalid_room";
      readonly message: string;
    };

export interface CollabConnectionState {
  readonly accountId: string;
  readonly role: CollabMemberRole;
  readonly displayName?: string | null | undefined;
  readonly clientSessionId?: string | undefined;
  readonly generation?: number | undefined;
  readonly requestedGeneration?: number | undefined;
  readonly staleGeneration?: boolean | undefined;
  readonly entityDeleted?: boolean | undefined;
}

const collabConnectionStateSchema: z.ZodType<CollabConnectionState> = z.object({
  accountId: z.string().min(1),
  role: z.enum(["owner", "member", "guest"]),
  displayName: z.string().min(1).nullable().optional(),
  clientSessionId: z.string().min(1).optional(),
  generation: z.number().int().positive().optional(),
  requestedGeneration: z.number().int().positive().optional(),
  staleGeneration: z.boolean().optional(),
  entityDeleted: z.boolean().optional(),
});

/** Parses `?generation=<n>` query parameter as a positive integer, or returns undefined if absent/invalid. */
export function parseRequestedGeneration(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

export function adaptStorage(storage: DurableObjectStorage): DurableObjectSqliteStorage {
  return {
    sql: {
      exec(query, ...bindings) {
        return storage.sql.exec(query, ...bindings);
      },
    },
    transactionSync<T>(closure: () => T): T {
      return storage.transactionSync(closure);
    },
  };
}

export function readConnectionState(connection: Connection): CollabConnectionState | null {
  const parsed = collabConnectionStateSchema.safeParse(connection.state);
  return parsed.success ? parsed.data : null;
}

export function hasSubprotocol(request: Request, protocol: string): boolean {
  const header = request.headers.get("Sec-WebSocket-Protocol");
  if (!header) return false;
  return header
    .split(",")
    .map((entry) => entry.trim())
    .includes(protocol);
}

export function toUint8Array(message: Exclude<WSMessage, string>): Uint8Array {
  if (message instanceof Uint8Array) return message;
  if (message instanceof ArrayBuffer) return new Uint8Array(message);
  return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
}

export function sendFrame(connection: Connection, payload: Uint8Array): void {
  if (
    connection.readyState !== undefined &&
    connection.readyState !== WS_READY_STATE_CONNECTING &&
    connection.readyState !== WS_READY_STATE_OPEN
  ) {
    return;
  }
  try {
    connection.send(payload);
  } catch {
    // Ignore transient send errors on sockets tearing down concurrently.
  }
}
