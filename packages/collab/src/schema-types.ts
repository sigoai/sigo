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
      readonly mode: "restore_revision";
      readonly revisionId: string;
    };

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

export const COLLAB_ROOM_SYNC_MAX_REQUEST_BYTES: number = 1024 * 1024;

export const collabRoomSyncRequestSchema: z.ZodObject<{
  stateVector: z.ZodOptional<z.ZodString>;
  deleteSetHash: z.ZodOptional<z.ZodString>;
  generation: z.ZodOptional<z.ZodNumber>;
  update: z.ZodOptional<z.ZodString>;
}> = z.object({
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
