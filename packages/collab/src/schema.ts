import { getSchema, type AnyExtension, type JSONContent } from "@tiptap/core";
import { Blockquote } from "@tiptap/extension-blockquote";
import { Bold } from "@tiptap/extension-bold";
import { Code } from "@tiptap/extension-code";
import { Document } from "@tiptap/extension-document";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Heading } from "@tiptap/extension-heading";
import { HorizontalRule } from "@tiptap/extension-horizontal-rule";
import { Image } from "@tiptap/extension-image";
import { Italic } from "@tiptap/extension-italic";
import { Link } from "@tiptap/extension-link";
import { BulletList, ListItem, OrderedList, TaskList } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Strike } from "@tiptap/extension-strike";
import { Text } from "@tiptap/extension-text";
import { Markdown, MarkdownManager } from "@tiptap/markdown";
import type { Schema } from "@tiptap/pm/model";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { createCollabUniqueIdExtension } from "./block-id-extension.ts";
import { ensureJsonBlockIds } from "./block-ids.ts";
import { formatDocAsBotMarkdown } from "./bot-markdown.ts";
import { Callout } from "./callout-extension.ts";
import { CollabChecklistItem } from "./checklist-item.ts";
import { firstLine } from "./markdown-excerpt.ts";
import {
  cleanMentionTargetId,
  extractMentionReferencesFromDoc,
  extractMentionReferencesFromYDoc,
  MentionChip,
  parseCollabMentionUrl,
  type CollabMentionReference,
} from "./mention-extension.ts";
import { createCollabPasteExtension } from "./paste-preservation.ts";
import { SigoCodeBlock, UnsupportedHtmlMarkdownFallback } from "./schema-blocks.ts";
import { isWithinCollabSizeLimit } from "./schema-routes.ts";
import { createCollabTableExtensions } from "./table-extension.ts";
import { Toggle, ToggleSummary } from "./toggle-extension.ts";

// Shared rich-text collaboration schema, route contracts, and DOM-free markdown <-> Yjs conversions (ADR-0060).
// Both the Web/Desktop Tiptap editor and the `CollabRoom` Durable Object import their extension list from here.

/** Default Yjs XmlFragment name matching Tiptap Collaboration's default field. */
export const COLLAB_XML_FRAGMENT_NAME: string = "default";

/** Maximum Yjs document state size per collaborative rich-text body (512 KB, ADR-0060). */
export const COLLAB_MAX_STATE_BYTES: number = 512 * 1024;

/** Approaching-limit warning threshold (~78% of 512 KB = 400 KB, SIGO-798). */
export const COLLAB_SIZE_WARNING_THRESHOLD_BYTES: number = 400 * 1024;

/** WebSocket subprotocol negotiated on `/v1/workspaces/:id/rooms/:roomId`. */
export const COLLAB_ROOM_PROTOCOL: string = "sigo-collab-room.v1";

/** Idle window after which a Document revision closes automatically (5 minutes, ADR-0121). */
export const COLLAB_REVISION_IDLE_MS: number = 5 * 60 * 1000;

/** Default debounce window for markdown snapshot back-writes to `WorkspaceStore`. */
export const COLLAB_SNAPSHOT_DEBOUNCE_MS: number = 2_000;

/** Revision body size above which JSON is stored in R2 under `workspaces/<id>/revisions/`. */
export const COLLAB_REVISION_R2_THRESHOLD_BYTES: number = 32 * 1024;

/** Maximum size in bytes of one Workspace attachment, of any type (25 MB, ADR-0112). */
export const COLLAB_ATTACHMENT_MAX_BYTES: number = 25 * 1024 * 1024;

/** Weekly interval between `collab_attachment_refs` mark-and-sweep alarms (7 days, ADR-0069). */
export const COLLAB_ATTACHMENT_SWEEP_INTERVAL_MS: number = 7 * 24 * 60 * 60 * 1000;

/** Retention window after an attachment's references drop to zero before R2 deletion (30 days, ADR-0069). */
export const COLLAB_ATTACHMENT_RETENTION_MS: number = 30 * 24 * 60 * 60 * 1000;

/** Grace period after upload so newly uploaded images awaiting `BodySettled` are never marked unreferenced. */
export const COLLAB_ATTACHMENT_UPLOAD_GRACE_MS: number = 10 * 60 * 1000;

/** The raster images that are shown in the page. Everything else, SVG too, is only ever a download. */
export const INLINE_ATTACHMENT_TYPES: readonly [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
] = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"];

export {
  COLLAB_ROOM_SYNC_MAX_REQUEST_BYTES,
  collabBodyKindSchema,
  collabEntityTypeSchema,
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
  type CollabRevisionInput,
  type CollabRevisionPage,
  collabRevisionBodySchema,
  collabRevisionDetailSchema,
  collabRevisionSummarySchema,
  collabRevisionNameSchema,
  collabRoomSyncRequestSchema,
  collabRoomSyncResponseSchema,
  workspaceAttachmentUploadResponseSchema,
  type CollabBodyKind,
  type CollabEntityType,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
  type CollabRoomRouteMatch,
  type CollabRoomSyncRequest,
  type CollabRoomSyncResponse,
  type ParsedCollabRoomId,
  type ParsedCollabRoomObjectName,
  type WorkspaceAttachmentRouteMatch,
  type WorkspaceAttachmentUploadResponse,
} from "./schema-types.ts";

/**
 * Creates the single shared Tiptap extension list used by both the client rich-text editor
 * and `CollabRoom` on the server (ADR-0060, ADR-0069).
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
    TaskList.extend({ content: "(taskItem | listItem)+" }),
    CollabChecklistItem,
    Toggle,
    ToggleSummary,
    SigoCodeBlock,
    Blockquote,
    Callout,
    Link.configure({ openOnClick: false }),
    MentionChip,
    Image,
    ...createCollabTableExtensions(),
    createCollabUniqueIdExtension(),
    createCollabPasteExtension(markdownToProseMirrorJson),
    UnsupportedHtmlMarkdownFallback,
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
  for (const mark of node.marks ?? []) {
    const href = mark.type === "link" ? mark.attrs?.["href"] : undefined;
    const mention = typeof href === "string" ? parseCollabMentionUrl(href) : null;
    if (mention?.kind === "explainer") {
      return {
        type: "mentionChip",
        attrs: {
          kind: mention.kind,
          targetId: cleanMentionTargetId(mention.kind, mention.targetId),
          label: "",
        },
      };
    }
  }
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

/** Keeps pre-collaboration Markdown seeds from storing a caller-supplied Explainer caption. */
export function redactExplainerMentionMarkdown(markdown: string): string {
  if (!markdown.includes("sigo://explainer/")) return markdown;
  const doc = markdownToProseMirrorJson(markdown);
  if (!extractMentionReferencesFromDoc(doc).some(({ targetKind }) => targetKind === "explainer"))
    return markdown;
  return proseMirrorJsonToMarkdown(doc);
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
      const json = ensureJsonBlockIds(markdownToProseMirrorJson(markdown));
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

/** Serializes ProseMirror JSON to Bot-facing GFM Markdown with `<!-- block:<blockId> -->` headers. */
export function docToBotMarkdown(doc: JSONContent): string {
  return formatDocAsBotMarkdown(doc, (block) =>
    proseMirrorJsonToMarkdown({ type: "doc", content: [block] }),
  );
}

/** Reads a live `Y.Doc` fragment and renders Bot-facing GFM Markdown with `<!-- block:<blockId> -->`. */
export function yDocToBotMarkdown(doc: Y.Doc, field: string = COLLAB_XML_FRAGMENT_NAME): string {
  const fragment = doc.getXmlFragment(field);
  if (fragment.length === 0) return "";
  const json = yXmlFragmentToProsemirrorJSON(fragment) as JSONContent;
  return docToBotMarkdown(json);
}

/** Reads an encoded Yjs state update and renders Bot-facing GFM Markdown with `<!-- block:<blockId> -->`. */
export function yjsStateToBotMarkdown(
  state: Uint8Array,
  field: string = COLLAB_XML_FRAGMENT_NAME,
): string {
  const doc = new Y.Doc();
  try {
    if (state.byteLength > 0) {
      Y.applyUpdate(doc, state);
    }
    return yDocToBotMarkdown(doc, field);
  } finally {
    doc.destroy();
  }
}

/**
 * Extracts deduplicated mention chip references and one-line context excerpts from a ProseMirror
 * JSON document, a live `Y.Doc`, or canonical GFM Markdown (ADR-0069, SIGO-799).
 */
export function extractMentionReferences(
  source: JSONContent | Y.Doc | string,
  field: string = COLLAB_XML_FRAGMENT_NAME,
): readonly CollabMentionReference[] {
  if (typeof source === "string") {
    if (!source.includes("sigo://")) return [];
    return extractMentionReferencesFromDoc(markdownToProseMirrorJson(source));
  }
  if (source instanceof Y.Doc) {
    return extractMentionReferencesFromYDoc(source, field);
  }
  return extractMentionReferencesFromDoc(source);
}

/** How a text starts, as one line without its formatting. */
export function markdownExcerpt(markdown: string): string {
  return firstLine(markdownToProseMirrorJson(markdown));
}

export { sanitizePastedHtml, shouldParsePastedMarkdown } from "./paste-preservation.ts";

export {
  COLLAB_MENTION_KINDS,
  MentionChip,
  PRIVATE_EXPLAINER_LABEL,
  extractMentionReferencesFromDoc,
  extractMentionReferencesFromYDoc,
  formatCollabMentionUrl,
  mentionDisplayText,
  normalizeCollabMentionKind,
  parseCollabMentionUrl,
  type CollabMentionAttrs,
  type CollabMentionKind,
  type CollabMentionReference,
  type MentionChipOptions,
} from "./mention-extension.ts";

export {
  COLLAB_COMPACTION_IDLE_MS,
  COLLAB_COMPACTION_THRESHOLD_BYTES,
  COLLAB_INITIAL_GENERATION,
  COLLAB_STALE_GENERATION_CLOSE_CODE,
  COLLAB_TITLE_XML_FRAGMENT_NAME,
  collabErrorCodeSchema,
  collabReadOnlyReasonSchema,
  collabWireMessageSchema,
  type CollabErrorCode,
  type CollabReadOnlyReason,
  type CollabRoomMetricEvent,
  type CollabRoomStats,
  type CollabWireMessage,
} from "./generation-contract.ts";

export {
  COLLAB_CALLOUT_VARIANTS,
  Callout,
  normalizeCalloutVariant,
  type CalloutOptions,
  type CollabCalloutVariant,
} from "./callout-extension.ts";

export {
  SigoTable,
  SigoTableCell,
  SigoTableHeader,
  SigoTableRow,
  createCollabTableExtensions,
} from "./table-extension.ts";

export {
  Toggle,
  ToggleSummary,
  type ToggleOptions,
  type ToggleSummaryOptions,
} from "./toggle-extension.ts";

export {
  COLLAB_BLOCK_ID_ATTRIBUTE,
  COLLAB_BLOCK_NODE_TYPES,
  COLLAB_SCHEMA_VERSION,
  collectJsonBlockIds,
  createCollabBlockId,
  ensureJsonBlockIds,
  isCollabBlockNodeType,
  isValidBlockId,
  stripBlockIds,
} from "./block-ids.ts";

export {
  DOCUMENT_EDIT_REQUEST_MAX_BYTES,
  documentEditPath,
  documentEditSnapshotSchema,
  saveDocumentEditInputSchema,
  saveDocumentEditResultSchema,
  type SaveDocumentEditInput,
  type SaveDocumentEditResult,
} from "./document-contract.ts";

export * from "./title-fragment.ts";

export {
  collabRevisionR2Key,
  collabRoomPath,
  collabRoomSyncPath,
  collabDescriptionConversionPath,
  extractWorkspaceAttachmentIds,
  formatCollabRoomObjectName,
  formatDocumentBodyRoomId,
  formatProjectBriefRoomId,
  formatTaskDescriptionRoomId,
  getCollabSizeStatus,
  isInlineAttachmentType,
  readAttachmentPath,
  isValidWorkspaceAttachmentId,
  isWithinCollabSizeLimit,
  measureYjsStateBytes,
  type CollabSizeStatus,
  parseCollabRoomId,
  parseCollabRoomObjectName,
  readCollabRoomRoute,
  readWorkspaceAttachmentRoute,
  workspaceAttachmentPath,
  workspaceAttachmentR2Key,
  workspaceAttachmentR2Prefix,
  workspaceAttachmentUploadPath,
} from "./schema-routes.ts";

export * from "./task-description-conversion-contract.ts";

export {
  readTaskDescriptionSelection,
  type SelectedDescriptionEntry,
} from "./task-description-selection.ts";
export * from "./document-comment-anchors.ts";
