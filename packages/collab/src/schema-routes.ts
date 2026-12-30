// Workspace room and attachment route helpers shared by the API and CollabRoom.
import { z } from "zod";

import {
  INLINE_ATTACHMENT_TYPES,
  COLLAB_MAX_STATE_BYTES,
  COLLAB_SIZE_WARNING_THRESHOLD_BYTES,
} from "./schema-limits.ts";
import type {
  CollabRoomRouteMatch,
  ParsedCollabRoomId,
  ParsedCollabRoomObjectName,
  WorkspaceAttachmentRouteMatch,
} from "./schema-types.ts";

const WORKSPACES_BASE_PATH = "/v1/workspaces";

/** Formats the canonical room ID for a Task description (`task-description:<taskId>`). */
export function formatTaskDescriptionRoomId(taskId: string): string {
  return `task-description:${taskId}`;
}

/** Formats the canonical room ID for a Project brief. */
export function formatProjectBriefRoomId(projectId: string): string {
  return `project-brief:${projectId}`;
}

/** Formats the canonical room ID for a Document body (`document-body:<documentId>`). */
export function formatDocumentBodyRoomId(documentId: string): string {
  return `document-body:${documentId}`;
}

/** Formats the Durable Object name for a `CollabRoom` (`<workspaceId>/<roomId>`). */
export function formatCollabRoomObjectName(workspaceId: string, roomId: string): string {
  return `${workspaceId}/${roomId}`;
}

/** Parses a `CollabRoom` room ID into its entity type, body kind, and entity ID. */
export function parseCollabRoomId(roomId: string): ParsedCollabRoomId | null {
  const colon = roomId.indexOf(":");
  const prefix = roomId.slice(0, colon);
  const entityId = roomId.slice(colon + 1);
  if (colon < 0 || !entityId || entityId.includes("/")) return null;
  if (prefix === "task-description")
    return { entityType: "task", bodyKind: "description", entityId };
  if (prefix === "document-body" && z.uuid().safeParse(entityId).success) {
    return { entityType: "document", bodyKind: "body", entityId };
  }
  if (prefix === "project-brief" && z.uuid().safeParse(entityId).success) {
    return { entityType: "project", bodyKind: "brief", entityId };
  }
  return null;
}

/** Parses a `CollabRoom` DO object name (`<workspaceId>/<roomId>`). */
export function parseCollabRoomObjectName(name: string): ParsedCollabRoomObjectName | null {
  const slashIndex = name.indexOf("/");
  if (slashIndex <= 0) return null;
  const bindingId = name.slice(0, slashIndex);
  const [workspaceId, suffix, ...extra] = bindingId.split("~");
  if (extra.length || (suffix !== undefined && !z.uuid().safeParse(suffix).success)) return null;
  const roomId = name.slice(slashIndex + 1);
  if (!workspaceId || !roomId || parseCollabRoomId(roomId) === null) return null;
  return { workspaceId, roomId };
}

/** API-origin WebSocket path for a Workspace `CollabRoom` (`/v1/workspaces/:id/rooms/:roomId`). */
export function collabRoomPath(workspaceId: string, roomId: string): string {
  return `${WORKSPACES_BASE_PATH}/${encodeURIComponent(workspaceId)}/rooms/${encodeURIComponent(roomId)}`;
}

/** API-origin state-vector offline sync path (`/v1/workspaces/:id/rooms/:roomId/sync`). */
export function collabRoomSyncPath(workspaceId: string, roomId: string): string {
  return `${collabRoomPath(workspaceId, roomId)}/sync`;
}

export function collabDescriptionConversionPath(workspaceId: string, roomId: string): string {
  return `${collabRoomPath(workspaceId, roomId)}/description-conversion`;
}

/** R2 object key for an overflowed revision body (`workspaces/<id>/revisions/<revId>.json`). */
export function collabRevisionR2Key(workspaceId: string, revisionId: string): string {
  return `workspaces/${workspaceId}/revisions/${revisionId}.json`;
}

/** API-origin upload path for a Workspace attachment (`/v1/workspaces/:id/attachments`). */
export function workspaceAttachmentUploadPath(workspaceId: string): string {
  return `${WORKSPACES_BASE_PATH}/${encodeURIComponent(workspaceId)}/attachments`;
}

/** API-origin fetch path for a Workspace attachment (`/v1/workspaces/:id/attachments/:attachmentId`). */
export function workspaceAttachmentPath(workspaceId: string, attachmentId: string): string {
  return `${WORKSPACES_BASE_PATH}/${encodeURIComponent(workspaceId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

/** R2 object key for a Workspace attachment (`workspaces/<id>/attachments/<attachmentId>`). */
export function workspaceAttachmentR2Key(workspaceId: string, attachmentId: string): string {
  return `workspaces/${workspaceId}/attachments/${attachmentId}`;
}

/** R2 prefix for all Workspace attachments (`workspaces/<id>/attachments/`). */
export function workspaceAttachmentR2Prefix(workspaceId: string): string {
  return `workspaces/${workspaceId}/attachments/`;
}

/** Whether an attachment of this type is shown in the page. */
export function isInlineAttachmentType(contentType: string): boolean {
  const normalized = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return (INLINE_ATTACHMENT_TYPES as readonly string[]).includes(normalized);
}

const SAFE_ATTACHMENT_ID = /^[A-Za-z0-9_-]{8,128}$/;
const WORKSPACE_ATTACHMENT_URL_RE =
  /\/v1\/workspaces\/([^/\s)"'<>]+)\/attachments\/([A-Za-z0-9_-]{8,128})/g;

/** Returns whether an attachment ID is a safe opaque token without path traversal characters. */
export function isValidWorkspaceAttachmentId(attachmentId: string): boolean {
  return SAFE_ATTACHMENT_ID.test(attachmentId);
}

/**
 * Extracts unique Workspace attachment IDs referenced in markdown/text content via
 * `/v1/workspaces/<workspaceId>/attachments/<attachmentId>` URLs.
 */
export function extractWorkspaceAttachmentIds(text: string, workspaceId?: string): string[] {
  if (!text.includes("/attachments/")) return [];
  const found = new Set<string>();
  WORKSPACE_ATTACHMENT_URL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WORKSPACE_ATTACHMENT_URL_RE.exec(text)) !== null) {
    const rawWorkspace = match[1];
    const attachmentId = match[2];
    if (!rawWorkspace || !attachmentId || !isValidWorkspaceAttachmentId(attachmentId)) continue;
    if (workspaceId !== undefined) {
      const decodedWorkspace = decodeSegment(rawWorkspace);
      if (decodedWorkspace !== workspaceId) continue;
    }
    found.add(attachmentId);
  }
  return [...found].sort();
}

/**
 * Parses `/v1/workspaces/:id/attachments` and `/v1/workspaces/:id/attachments/:attachmentId`.
 */
export function readWorkspaceAttachmentRoute(
  pathname: string,
): WorkspaceAttachmentRouteMatch | undefined {
  const prefix = `${WORKSPACES_BASE_PATH}/`;
  if (!pathname.startsWith(prefix)) return undefined;
  const parts = pathname.slice(prefix.length).split("/");
  if (parts.length < 2 || parts[1] !== "attachments") return undefined;

  const rawWorkspaceId = parts[0];
  if (!rawWorkspaceId) return undefined;
  const workspaceId = decodeSegment(rawWorkspaceId);
  if (!workspaceId) return undefined;

  if (parts.length === 2) {
    return { workspaceId, mode: "upload" };
  }
  if (parts.length === 3 && parts[2]) {
    const attachmentId = decodeSegment(parts[2]);
    if (!attachmentId || !isValidWorkspaceAttachmentId(attachmentId)) return undefined;
    return { workspaceId, attachmentId, mode: "get" };
  }
  return undefined;
}

/** The path of an attachment as the Service writes it, or undefined for every other address. */
export function readAttachmentPath(url: string): string | undefined {
  const route = readWorkspaceAttachmentRoute(url);
  return route?.mode === "get"
    ? workspaceAttachmentPath(route.workspaceId, route.attachmentId)
    : undefined;
}

function decodeSegment(segment: string): string | undefined {
  try {
    const decoded = decodeURIComponent(segment);
    return decoded.length > 0 ? decoded : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Parses `/v1/workspaces/:id/rooms/:roomId` and its revision sub-routes:
 * - `/v1/workspaces/:id/rooms/:roomId` (WebSocket)
 * - `/v1/workspaces/:id/rooms/:roomId/revisions` (GET)
 * - `/v1/workspaces/:id/rooms/:roomId/revisions/:revisionId` (GET)
 * - `/v1/workspaces/:id/rooms/:roomId/revisions/:revisionId/name` (POST, use now for the current text)
 * - `/v1/workspaces/:id/rooms/:roomId/revisions/:revisionId/restore` (POST)
 */
export function readCollabRoomRoute(pathname: string): CollabRoomRouteMatch | undefined {
  const prefix = `${WORKSPACES_BASE_PATH}/`;
  if (!pathname.startsWith(prefix)) return undefined;
  const parts = pathname.slice(prefix.length).split("/");
  if (parts.length < 3 || parts[1] !== "rooms") return undefined;

  const rawWorkspaceId = parts[0];
  const rawRoomId = parts[2];
  if (!rawWorkspaceId || !rawRoomId) return undefined;

  const workspaceId = decodeSegment(rawWorkspaceId);
  const roomId = decodeSegment(rawRoomId);
  if (!workspaceId || !roomId) return undefined;

  if (parts.length === 3) {
    return { workspaceId, roomId, mode: "ws" };
  }
  if (parts.length === 4 && parts[3] === "document")
    return { workspaceId, roomId, mode: "document" };
  if (parts.length === 4 && parts[3] === "description-conversion")
    return { workspaceId, roomId, mode: "description-conversion" };
  if (parts.length === 4 && parts[3] === "sync") return { workspaceId, roomId, mode: "sync" };
  if (parts.length === 4 && parts[3] === "revisions") {
    return { workspaceId, roomId, mode: "list_revisions" };
  }
  if (parts.length === 5 && parts[3] === "revisions" && parts[4]) {
    const revisionId = decodeSegment(parts[4]);
    if (!revisionId) return undefined;
    return { workspaceId, roomId, mode: "get_revision", revisionId };
  }
  if (
    parts.length === 6 &&
    parts[3] === "revisions" &&
    parts[4] &&
    (parts[5] === "restore" || parts[5] === "name")
  ) {
    const revisionId = decodeSegment(parts[4]);
    if (!revisionId) return undefined;
    return {
      workspaceId,
      roomId,
      mode: parts[5] === "name" ? "name_revision" : "restore_revision",
      revisionId,
    };
  }
  return undefined;
}

export type CollabSizeStatus = "ok" | "approaching" | "exceeded";

/** Returns whether a serialized Yjs state byte length fits within the 512 KB cap. */
export function isWithinCollabSizeLimit(
  byteLength: number,
  maxBytes: number = COLLAB_MAX_STATE_BYTES,
): boolean {
  return byteLength <= maxBytes;
}

/** Classifies a serialized Yjs state size against the approaching-limit warning and 512 KB cap. */
export function getCollabSizeStatus(
  byteLength: number,
  maxBytes: number = COLLAB_MAX_STATE_BYTES,
  warningThresholdBytes: number = COLLAB_SIZE_WARNING_THRESHOLD_BYTES,
): CollabSizeStatus {
  if (byteLength > maxBytes) return "exceeded";
  if (byteLength >= warningThresholdBytes) return "approaching";
  return "ok";
}

/** Measures the byte length of a serialized Yjs state update. */
export function measureYjsStateBytes(state: Uint8Array): number {
  return state.byteLength;
}
