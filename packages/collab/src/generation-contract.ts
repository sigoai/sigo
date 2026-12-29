// Shared room-generation, wire protocol, and idle-compaction contracts (ADR-0069).
import { z } from "zod";

/** Initial generation assigned to every new or pre-generation `CollabRoom`. */
export const COLLAB_INITIAL_GENERATION: number = 1;

/** Top-level Yjs XmlFragment name for Document titles (preserved across compaction and replay). */
export const COLLAB_TITLE_XML_FRAGMENT_NAME: string = "title";

/** Yjs state byte threshold (~250 KB) above which an idle or empty room compacts into a new generation. */
export const COLLAB_COMPACTION_THRESHOLD_BYTES: number = 250 * 1024;

/** Idle duration before an open room exceeding the compaction threshold switches generation (5 minutes). */
export const COLLAB_COMPACTION_IDLE_MS: number = 5 * 60 * 1000;

/** Non-permanent reconnectable WebSocket close code used when a room rejects or switches a stale generation. */
export const COLLAB_STALE_GENERATION_CLOSE_CODE: number = 4409;

export const collabErrorCodeSchema: z.ZodEnum<{
  size_limit_exceeded: "size_limit_exceeded";
  read_only: "read_only";
  not_found: "not_found";
  unauthorized: "unauthorized";
  invalid_room: "invalid_room";
  invalid_update: "invalid_update";
  restore_failed: "restore_failed";
  stale_generation: "stale_generation";
}> = z.enum([
  "size_limit_exceeded",
  "read_only",
  "not_found",
  "unauthorized",
  "invalid_room",
  "invalid_update",
  "restore_failed",
  "stale_generation",
]);
export type CollabErrorCode = z.infer<typeof collabErrorCodeSchema>;

export const collabReadOnlyReasonSchema: z.ZodEnum<{
  deleted: "deleted";
  restored: "restored";
  role_changed: "role_changed";
}> = z.enum(["deleted", "restored", "role_changed"]);
export type CollabReadOnlyReason = z.infer<typeof collabReadOnlyReasonSchema>;

export const collabWireMessageSchema: z.ZodDiscriminatedUnion<
  readonly [
    z.ZodObject<{ type: z.ZodLiteral<"revisions_changed"> }>,
    z.ZodObject<{
      type: z.ZodLiteral<"error">;
      code: typeof collabErrorCodeSchema;
      message: z.ZodString;
      maxBytes: z.ZodOptional<z.ZodNumber>;
      actualBytes: z.ZodOptional<z.ZodNumber>;
      generation: z.ZodOptional<z.ZodNumber>;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"role_changed">;
      readOnly: z.ZodBoolean;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"access_changed">;
      readOnly: z.ZodBoolean;
      reason: typeof collabReadOnlyReasonSchema;
    }>,
    z.ZodObject<{
      type: z.ZodLiteral<"generation">;
      generation: z.ZodNumber;
    }>,
  ],
  "type"
> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("revisions_changed") }),
  z.object({
    type: z.literal("error"),
    code: collabErrorCodeSchema,
    message: z.string(),
    maxBytes: z.number().int().positive().optional(),
    actualBytes: z.number().int().nonnegative().optional(),
    generation: z.number().int().positive().optional(),
  }),
  z.object({
    type: z.literal("role_changed"),
    readOnly: z.boolean(),
  }),
  z.object({
    type: z.literal("access_changed"),
    readOnly: z.boolean(),
    reason: collabReadOnlyReasonSchema,
  }),
  z.object({
    type: z.literal("generation"),
    generation: z.number().int().positive(),
  }),
]);
export type CollabWireMessage = z.infer<typeof collabWireMessageSchema>;

export interface CollabRoomStats {
  readonly generation: number;
  readonly stateBytes: number;
  readonly maxStateBytes: number;
  readonly compactionThresholdBytes: number;
  readonly compactionDirty: boolean;
  readonly compactionCount: number;
  readonly lastCompactedAt: number | null;
  readonly lastCompactedFromBytes: number | null;
  readonly lastCompactedToBytes: number | null;
  readonly lastActivityAt: number | null;
  readonly openConnections: number;
}

export interface CollabRoomMetricEvent {
  readonly event: "collab_room_state" | "collab_room_compacted" | "collab_room_size_limit_exceeded";
  readonly workspaceId: string;
  readonly roomId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly generation: number;
  readonly stateBytes: number;
  readonly maxStateBytes: number;
  readonly beforeBytes?: number | undefined;
  readonly afterBytes?: number | undefined;
  readonly fromGeneration?: number | undefined;
  readonly toGeneration?: number | undefined;
  readonly closedConnections?: number | undefined;
}
