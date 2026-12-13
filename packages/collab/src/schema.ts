import {
  Extension,
  getSchema,
  type AnyExtension,
  type JSONContent,
  type MarkdownToken,
} from "@tiptap/core";
import { Blockquote } from "@tiptap/extension-blockquote";
import { Bold } from "@tiptap/extension-bold";
import { Code } from "@tiptap/extension-code";
import { CodeBlock } from "@tiptap/extension-code-block";
import { Document } from "@tiptap/extension-document";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Heading } from "@tiptap/extension-heading";
import { HorizontalRule } from "@tiptap/extension-horizontal-rule";
import { Image } from "@tiptap/extension-image";
import { Italic } from "@tiptap/extension-italic";
import { Link } from "@tiptap/extension-link";
import { BulletList, ListItem, OrderedList, TaskItem, TaskList } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Strike } from "@tiptap/extension-strike";
import { Text } from "@tiptap/extension-text";
import { Markdown, MarkdownManager } from "@tiptap/markdown";
import type { Schema } from "@tiptap/pm/model";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { z } from "zod";

// Shared rich-text collaboration schema, route contracts, and DOM-free markdown <-> Yjs conversions (ADR-0060).
// Both the Web/Desktop Tiptap editor and the `CollabRoom` Durable Object import their extension list from here.

const WORKSPACES_BASE_PATH = "/v1/workspaces";

/** Default Yjs XmlFragment name matching Tiptap Collaboration's default field. */
export const COLLAB_XML_FRAGMENT_NAME: string = "default";

/** Maximum Yjs document state size per collaborative rich-text body (512 KB, ADR-0060). */
export const COLLAB_MAX_STATE_BYTES: number = 512 * 1024;

/** WebSocket subprotocol negotiated on `/v1/workspaces/:id/rooms/:roomId`. */
export const COLLAB_ROOM_PROTOCOL: string = "sigo-collab-room.v1";

/** Idle window after which a Description revision closes automatically (5 minutes, ADR-0060). */
export const COLLAB_REVISION_IDLE_MS: number = 5 * 60 * 1000;

/** Default debounce window for markdown snapshot back-writes to `WorkspaceStore`. */
export const COLLAB_SNAPSHOT_DEBOUNCE_MS: number = 2_000;

/** Revision body size above which markdown is stored in R2 under `workspaces/<id>/revisions/`. */
export const COLLAB_REVISION_R2_THRESHOLD_BYTES: number = 32 * 1024;

/** Maximum size in bytes for a single Workspace description image attachment (10 MB). */
export const COLLAB_ATTACHMENT_MAX_BYTES: number = 10 * 1024 * 1024;

/** Allowed raster image MIME types for Workspace description attachments (SVG excluded to prevent script execution). */
export const COLLAB_ATTACHMENT_ALLOWED_MIME_TYPES: readonly [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
] = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"];

export type WorkspaceAttachmentRouteMatch =
  | {
      readonly workspaceId: string;
      readonly mode: "upload";
    }
  | {
      readonly workspaceId: string;
      readonly attachmentId: string;
      readonly mode: "get";
    };

export const workspaceAttachmentUploadResponseSchema: z.ZodObject<{
  id: z.ZodString;
  workspaceId: z.ZodString;
  url: z.ZodString;
  contentType: z.ZodString;
  byteLength: z.ZodNumber;
  filename: z.ZodString;
}> = z.object({
  id: z.string().min(1),
  workspaceId: z.string().min(1),
  url: z.string().min(1),
  contentType: z.string().min(1),
  byteLength: z.number().int().positive(),
  filename: z.string().min(1),
});
export type WorkspaceAttachmentUploadResponse = z.infer<
  typeof workspaceAttachmentUploadResponseSchema
>;

export const collabEntityTypeSchema: z.ZodEnum<{
  task: "task";
  document: "document";
  project: "project";
}> = z.enum(["task", "document", "project"]);
export type CollabEntityType = z.infer<typeof collabEntityTypeSchema>;

export const collabBodyKindSchema: z.ZodEnum<{
  description: "description";
  body: "body";
  brief: "brief";
}> = z.enum(["description", "body", "brief"]);
export type CollabBodyKind = z.infer<typeof collabBodyKindSchema>;

export interface ParsedCollabRoomId {
  readonly entityType: CollabEntityType;
  readonly bodyKind: CollabBodyKind;
  readonly entityId: string;
}

export interface ParsedCollabRoomObjectName {
  readonly workspaceId: string;
  readonly roomId: string;
}

export type CollabRoomRouteMatch =
  | {
      readonly workspaceId: string;
      readonly roomId: string;
      readonly mode: "ws" | "document";
    }
  | {
      readonly workspaceId: string;
      readonly roomId: string;
      readonly mode: "list_revisions";
    }
  | {
      readonly workspaceId: string;
      readonly roomId: string;
      readonly mode: "get_revision";
      readonly revisionId: string;
    }
  | {
      readonly workspaceId: string;
      readonly roomId: string;
      readonly mode: "restore_revision";
      readonly revisionId: string;
    };

export const collabErrorCodeSchema: z.ZodEnum<{
  size_limit_exceeded: "size_limit_exceeded";
  read_only: "read_only";
  not_found: "not_found";
  unauthorized: "unauthorized";
  invalid_room: "invalid_room";
  restore_failed: "restore_failed";
}> = z.enum([
  "size_limit_exceeded",
  "read_only",
  "not_found",
  "unauthorized",
  "invalid_room",
  "restore_failed",
]);
export type CollabErrorCode = z.infer<typeof collabErrorCodeSchema>;

export const collabWireMessageSchema: z.ZodDiscriminatedUnion<
  readonly [
    z.ZodObject<{
      type: z.ZodLiteral<"error">;
      code: typeof collabErrorCodeSchema;
      message: z.ZodString;
      maxBytes: z.ZodOptional<z.ZodNumber>;
      actualBytes: z.ZodOptional<z.ZodNumber>;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"role_changed">;
      readOnly: z.ZodBoolean;
    }>,
  ],
  "type"
> = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("error"),
    code: collabErrorCodeSchema,
    message: z.string(),
    maxBytes: z.number().int().positive().optional(),
    actualBytes: z.number().int().nonnegative().optional(),
  }),
  z.object({
    type: z.literal("role_changed"),
    readOnly: z.boolean(),
  }),
]);
export type CollabWireMessage = z.infer<typeof collabWireMessageSchema>;

export const collabRevisionSummarySchema: z.ZodObject<{
  id: z.ZodString;
  roomId: z.ZodString;
  entityType: z.ZodString;
  entityId: z.ZodString;
  revisionNumber: z.ZodNumber;
  byteLength: z.ZodNumber;
  editorAccountIds: z.ZodArray<z.ZodString>;
  editorNames: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
  createdAt: z.ZodNumber;
}> = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  revisionNumber: z.number().int().positive(),
  byteLength: z.number().int().nonnegative(),
  editorAccountIds: z.array(z.string()),
  editorNames: z.record(z.string(), z.string()).optional(),
  createdAt: z.number().int(),
});
export type CollabRevisionSummary = z.infer<typeof collabRevisionSummarySchema>;

export const collabRevisionDetailSchema: z.ZodObject<{
  id: z.ZodString;
  roomId: z.ZodString;
  entityType: z.ZodString;
  entityId: z.ZodString;
  revisionNumber: z.ZodNumber;
  byteLength: z.ZodNumber;
  editorAccountIds: z.ZodArray<z.ZodString>;
  editorNames: z.ZodOptional<z.ZodRecord<z.ZodString, z.ZodString>>;
  createdAt: z.ZodNumber;
  markdown: z.ZodString;
}> = collabRevisionSummarySchema.extend({
  markdown: z.string(),
});
export type CollabRevisionDetail = z.infer<typeof collabRevisionDetailSchema>;

/** Formats the canonical room ID for a Task description (`task-description:<taskId>`). */
export function formatTaskDescriptionRoomId(taskId: string): string {
  return `task-description:${taskId}`;
}

/** Formats the canonical room ID for a Project brief. */
export function formatProjectBriefRoomId(projectId: string): string {
  return `project-brief:${projectId}`;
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
  const workspaceId = name.slice(0, slashIndex);
  const roomId = name.slice(slashIndex + 1);
  if (!workspaceId || !roomId || parseCollabRoomId(roomId) === null) return null;
  return { workspaceId, roomId };
}

/** API-origin WebSocket path for a Workspace `CollabRoom` (`/v1/workspaces/:id/rooms/:roomId`). */
export function collabRoomPath(workspaceId: string, roomId: string): string {
  return `${WORKSPACES_BASE_PATH}/${encodeURIComponent(workspaceId)}/rooms/${encodeURIComponent(roomId)}`;
}

/** R2 object key for an overflowed Description revision body (`workspaces/<id>/revisions/<revId>.md`). */
export function collabRevisionR2Key(workspaceId: string, revisionId: string): string {
  return `workspaces/${workspaceId}/revisions/${revisionId}.md`;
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

/** Returns whether a MIME type is permitted for Workspace description image attachments. */
export function isAllowedCollabAttachmentMimeType(contentType: string): boolean {
  const normalized = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  return (COLLAB_ATTACHMENT_ALLOWED_MIME_TYPES as readonly string[]).includes(normalized);
}

const SAFE_ATTACHMENT_ID = /^[A-Za-z0-9_-]{8,128}$/;

/** Returns whether an attachment ID is a safe opaque token without path traversal characters. */
export function isValidWorkspaceAttachmentId(attachmentId: string): boolean {
  return SAFE_ATTACHMENT_ID.test(attachmentId);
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
  if (parts.length === 4 && parts[3] === "revisions") {
    return { workspaceId, roomId, mode: "list_revisions" };
  }
  if (parts.length === 5 && parts[3] === "revisions" && parts[4]) {
    const revisionId = decodeSegment(parts[4]);
    if (!revisionId) return undefined;
    return { workspaceId, roomId, mode: "get_revision", revisionId };
  }
  if (parts.length === 6 && parts[3] === "revisions" && parts[4] && parts[5] === "restore") {
    const revisionId = decodeSegment(parts[4]);
    if (!revisionId) return undefined;
    return { workspaceId, roomId, mode: "restore_revision", revisionId };
  }
  return undefined;
}

/** Returns whether a serialized Yjs state byte length fits within the 512 KB cap. */
export function isWithinCollabSizeLimit(
  byteLength: number,
  maxBytes: number = COLLAB_MAX_STATE_BYTES,
): boolean {
  return byteLength <= maxBytes;
}

/** Measures the byte length of a serialized Yjs state update. */
export function measureYjsStateBytes(state: Uint8Array): number {
  return state.byteLength;
}

/**
 * Preserves unsupported block markdown syntax (for example GFM tables) as plain-text paragraphs
 * rather than dropping tokens that have no dedicated node in the shared schema (ADR-0060).
 */
const UnsupportedTableMarkdownFallback = Extension.create({
  name: "sigoUnsupportedTableFallback",
  markdownTokenName: "table",
  parseMarkdown(token: MarkdownToken) {
    const raw = (token.raw ?? "").trim();
    if (!raw) return [];
    const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
    return lines.map((line) => ({
      type: "paragraph",
      content: [{ type: "text", text: line }],
    }));
  },
});

/**
 * Creates the single shared Tiptap extension list used by both the client rich-text editor
 * and `CollabRoom` on the server (ADR-0060).
 */
export function createCollabExtensions(): AnyExtension[] {
  return [
    Document,
    Paragraph,
    Text,
    HardBreak,
    HorizontalRule,
    Heading.configure({ levels: [1, 2, 3, 4, 5, 6] }),
    Bold,
    Italic,
    Strike,
    Code,
    BulletList,
    OrderedList,
    ListItem,
    TaskList,
    TaskItem.configure({ nested: true }),
    CodeBlock,
    Blockquote,
    Link.configure({ openOnClick: false }),
    Image,
    UnsupportedTableMarkdownFallback,
    Markdown,
  ];
}

let cachedSchema: Schema | undefined;
let cachedMarkdownManager: MarkdownManager | undefined;

/** Returns the cached DOM-free ProseMirror Schema derived from `createCollabExtensions()`. */
export function getCollabProseMirrorSchema(): Schema {
  if (!cachedSchema) {
    cachedSchema = getSchema(createCollabExtensions());
  }
  return cachedSchema;
}

/** Returns the cached DOM-free Tiptap `MarkdownManager` configured with `createCollabExtensions()`. */
export function getCollabMarkdownManager(): MarkdownManager {
  if (!cachedMarkdownManager) {
    cachedMarkdownManager = new MarkdownManager({
      extensions: createCollabExtensions(),
      markedOptions: { gfm: true, breaks: false },
    });
  }
  return cachedMarkdownManager;
}

const EMPTY_DOC_JSON: JSONContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

function isEmptyJsonContent(doc: JSONContent): boolean {
  const children = doc.content;
  if (!children || children.length === 0) return true;
  if (children.length === 1) {
    const only = children[0];
    if (only && only.type === "paragraph" && (!only.content || only.content.length === 0)) {
      return true;
    }
  }
  return false;
}

function normalizeTextContent(node: JSONContent): JSONContent {
  if (Array.isArray(node.content)) {
    const normalizedChildren: JSONContent[] = [];
    for (const child of node.content) {
      if (child.type === "text" && (!child.text || child.text.length === 0)) {
        continue;
      }
      normalizedChildren.push(normalizeTextContent(child));
    }
    return normalizedChildren.length > 0
      ? { ...node, content: normalizedChildren }
      : {
          type: node.type ?? "paragraph",
          ...(node.attrs !== undefined && { attrs: node.attrs }),
          ...(node.marks !== undefined && { marks: node.marks }),
        };
  }
  return node;
}

/** Parses markdown into validated ProseMirror JSON using the shared collaboration schema. */
export function markdownToProseMirrorJson(markdown: string): JSONContent {
  if (markdown.trim().length === 0) {
    return { type: "doc", content: [{ type: "paragraph" }] };
  }
  const manager = getCollabMarkdownManager();
  const parsed = manager.parse(markdown);
  const normalized = normalizeTextContent(parsed);
  if (
    normalized.type !== "doc" ||
    !Array.isArray(normalized.content) ||
    normalized.content.length === 0
  ) {
    return EMPTY_DOC_JSON;
  }
  // Validate and normalize against the ProseMirror schema so Yjs always receives schema-valid nodes.
  const schema = getCollabProseMirrorSchema();
  const pmNode = schema.nodeFromJSON(normalized);
  return pmNode.toJSON() as JSONContent;
}

/** Serializes ProseMirror JSON to canonical markdown using the shared collaboration schema. */
export function proseMirrorJsonToMarkdown(doc: JSONContent): string {
  if (isEmptyJsonContent(doc)) return "";
  const manager = getCollabMarkdownManager();
  return manager.serialize(doc).replace(/\s+$/, "");
}

/**
 * Converts markdown into a fresh encoded Yjs document state update (`Uint8Array`).
 * Used on the server for one-time markdown seeding and revision restores.
 */
export function markdownToYjsState(
  markdown: string,
  field: string = COLLAB_XML_FRAGMENT_NAME,
): Uint8Array {
  return encodeMarkdownState(markdown, field);
}

/** Checks a markdown seed using the largest encoded width of a Yjs client ID. */
export function markdownFitsCollabStateLimit(markdown: string): boolean {
  return isWithinCollabSizeLimit(
    encodeMarkdownState(markdown, COLLAB_XML_FRAGMENT_NAME, 0xffffffff).byteLength,
  );
}

function encodeMarkdownState(markdown: string, field: string, clientId?: number): Uint8Array {
  const doc = new Y.Doc();
  try {
    if (clientId !== undefined) doc.clientID = clientId;
    if (markdown.trim().length > 0) {
      const json = markdownToProseMirrorJson(markdown);
      const schema = getCollabProseMirrorSchema();
      const fragment = doc.getXmlFragment(field);
      prosemirrorJSONToYXmlFragment(schema, json, fragment);
    }
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

/**
 * Reads an encoded Yjs state update and renders canonical markdown via the shared schema.
 */
export function yjsStateToMarkdown(
  state: Uint8Array,
  field: string = COLLAB_XML_FRAGMENT_NAME,
): string {
  const doc = new Y.Doc();
  try {
    if (state.byteLength > 0) {
      Y.applyUpdate(doc, state);
    }
    const fragment = doc.getXmlFragment(field);
    if (fragment.length === 0) return "";
    const json = yXmlFragmentToProsemirrorJSON(fragment) as JSONContent;
    return proseMirrorJsonToMarkdown(json);
  } finally {
    doc.destroy();
  }
}

export {
  DOCUMENT_EDIT_REQUEST_MAX_BYTES,
  documentEditPath,
  documentEditSnapshotSchema,
  saveDocumentEditInputSchema,
  saveDocumentEditResultSchema,
  type SaveDocumentEditInput,
  type SaveDocumentEditResult,
} from "./document-contract.ts";
