import type { JSONContent } from "@tiptap/core";
import { z } from "zod";

// Shared route and revision Zod schemas for `@sigo/collab/schema` (ADR-0060).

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
      readonly mode: "ws" | "document" | "sync" | "description-conversion";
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
      readonly mode: "restore_revision" | "name_revision";
      readonly revisionId: string;
    };

export const collabRevisionNameSchema: z.ZodType<string> = z
  .string()
  .transform((value) => value.trim().replace(/\s+/gu, " "))
  .refine((value) => Array.from(value).length <= 80);

export const COLLAB_CONTRACT_HEADER = "Sigo-Collab-Contract";
export const COLLAB_CONTRACT_VERSION = 2;

export interface CollabRevisionSummary {
  id: string;
  roomId: string;
  entityId: string;
  entityType: string;
  revisionNumber: number;
  byteLength: number;
  schemaVersion: number;
  createdAt: number;
  editors: { kind: "member"; accountId: string; name: string }[];
  cause: "start" | "edit" | "restore";
  restoredFromId: string | null;
  restoredFromCreatedAt: number | null;
  name: string | null;
  changes: {
    added: number;
    modified: number;
    deleted: number;
    moved: boolean;
    titleChanged: boolean;
  } | null;
}
export interface CollabRevisionDetail extends CollabRevisionSummary {
  body: JSONContent;
  title: string | null;
}
const content: z.ZodType<JSONContent> = z.lazy(() =>
  z
    .object({
      type: z.string(),
      attrs: z.record(z.string(), z.unknown()).optional(),
      content: z.array(content).optional(),
      text: z.string().optional(),
      marks: z.array(z.looseObject({ type: z.string() })).optional(),
    })
    .transform(({ type, attrs, content, text, marks }) => ({
      type,
      ...(attrs && { attrs }),
      ...(content && { content }),
      ...(text !== undefined && { text }),
      ...(marks && { marks }),
    })),
);

const summary = z.object({
  id: z.string().min(1),
  roomId: z.string().min(1),
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  revisionNumber: z.number().int().positive(),
  byteLength: z.number().int().nonnegative(),
  schemaVersion: z.number().int().positive(),
  editors: z.array(
    z.object({ kind: z.literal("member"), accountId: z.string(), name: z.string() }),
  ),
  cause: z.enum(["start", "edit", "restore"]),
  restoredFromId: z.string().nullable(),
  restoredFromCreatedAt: z.number().int().nullable(),
  name: z.string().nullable(),
  changes: z
    .object({
      added: z.number().int().nonnegative(),
      modified: z.number().int().nonnegative(),
      deleted: z.number().int().nonnegative(),
      moved: z.boolean(),
      titleChanged: z.boolean(),
    })
    .nullable(),
  createdAt: z.number().int(),
});

export const collabRevisionSummarySchema: z.ZodType<CollabRevisionSummary> = summary;

export const collabRevisionBodySchema: z.ZodType<JSONContent> = content.refine(
  (node) => node.type === "doc",
);
const detail = summary.extend({
  body: collabRevisionBodySchema,
  title: z.string().nullable(),
});
export const collabRevisionDetailSchema: z.ZodType<CollabRevisionDetail> = detail;

export interface CollabRevisionPage {
  revisions: CollabRevisionSummary[];
  nextCursor: number | null;
}
export interface CollabRevisionInput {
  readonly body: JSONContent;
  readonly title: string | null;
  readonly cause: CollabRevisionSummary["cause"];
  readonly restoredFromId: string | null;
  readonly restoredFromCreatedAt: number | null;
  readonly editorAccountIds: readonly string[];
  readonly editorNames?: Readonly<Record<string, string>> | undefined;
}

export const COLLAB_ROOM_SYNC_MAX_REQUEST_BYTES: number = 1024 * 1024;

const reapplySchema: z.ZodType<{ requestId: string; draftDigest: string; expectedDigest: string }> =
  z.strictObject({
    requestId: z.uuid(),
    draftDigest: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    expectedDigest: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  });
export const collabRoomSyncRequestSchema: z.ZodObject<{
  reapply: z.ZodOptional<typeof reapplySchema>;
  accountId: z.ZodOptional<z.ZodString>;
  stateVector: z.ZodOptional<z.ZodString>;
  deleteSetHash: z.ZodOptional<z.ZodString>;
  generation: z.ZodOptional<z.ZodNumber>;
  update: z.ZodOptional<z.ZodString>;
}> = z.object({
  reapply: reapplySchema.optional(),
  accountId: z.string().min(1).optional(),
  stateVector: z
    .string()
    .min(1)
    .max(128 * 1024)
    .optional(),
  deleteSetHash: z.string().min(1).max(128).optional(),
  generation: z.number().int().positive().optional(),
  update: z.string().min(1).max(COLLAB_ROOM_SYNC_MAX_REQUEST_BYTES).optional(),
});
export type CollabRoomSyncRequest = z.infer<typeof collabRoomSyncRequestSchema>;

export type CollabRoomSyncResponse =
  | {
      readonly kind: "up_to_date";
      readonly changed: false;
      readonly generation: number;
      readonly pushed: boolean;
    }
  | {
      readonly kind: "delta";
      readonly changed: true;
      readonly generation: number;
      readonly update: string;
      readonly pushed: boolean;
    }
  | {
      readonly kind: "stale_generation";
      readonly changed: true;
      readonly staleGeneration: true;
      readonly generation: number;
      readonly state: string;
    };

export const collabRoomSyncResponseSchema: z.ZodType<CollabRoomSyncResponse> = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("up_to_date"),
      changed: z.literal(false),
      generation: z.number().int().positive(),
      pushed: z.boolean(),
    }),
    z.object({
      kind: z.literal("delta"),
      changed: z.literal(true),
      generation: z.number().int().positive(),
      update: z.string().min(1),
      pushed: z.boolean(),
    }),
    z.object({
      kind: z.literal("stale_generation"),
      changed: z.literal(true),
      staleGeneration: z.literal(true),
      generation: z.number().int().positive(),
      state: z.string().min(1),
    }),
  ],
);
