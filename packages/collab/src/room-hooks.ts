// Host hooks and default timings for a collab room Durable Object (room.ts).
import { YServer } from "y-partyserver";

import type { CommentCompaction } from "./room-compaction.ts";
import type {
  CollabAdmissionResult,
  CollabBodySettledPayload,
  CollabRoomIdentity,
} from "./room-support.ts";
import type { CollabRevisionInput } from "./schema.ts";
import {
  COLLAB_COMPACTION_IDLE_MS,
  COLLAB_COMPACTION_THRESHOLD_BYTES,
  COLLAB_MAX_STATE_BYTES,
  COLLAB_REVISION_IDLE_MS,
  COLLAB_SNAPSHOT_DEBOUNCE_MS,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
  type CollabRoomMetricEvent,
} from "./schema.ts";
import type {
  DescriptionConversionBatch,
  DescriptionConversionWriteAdmission,
} from "./task-description-conversion-contract.ts";

/** Workspace-backed admission, registry, snapshot, and revision hooks implemented by the app room. */
export abstract class CollabRoomHooks<
  Env extends Cloudflare.Env = Cloudflare.Env,
> extends YServer<Env> {
  protected abstract loadCommentPositions(
    identity: CollabRoomIdentity,
  ): Promise<CommentCompaction | null>;

  /** Verifies the Account session (Bearer token or Desktop Account JWT) on connect. */
  protected abstract authenticateRequest(request: Request): Promise<string | null>;

  /** Queries `WorkspaceStore` for member role and entity/body admission + optional markdown seed. */
  protected abstract admitMember(
    identity: CollabRoomIdentity,
    accountId: string,
  ): Promise<CollabAdmissionResult>;

  /** Reserves a Task description write before the room accepts an update. */
  protected reserveBodyWrite(_identity: CollabRoomIdentity, _accountId: string): Promise<boolean> {
    return Promise.resolve(true);
  }

  protected abstract readDescriptionConversionBatch(
    identity: CollabRoomIdentity,
    operationId: string,
  ): Promise<DescriptionConversionBatch | null>;

  protected abstract reserveDescriptionConversionWrite(
    identity: CollabRoomIdentity,
    accountId: string,
    operationId: string,
  ): Promise<DescriptionConversionWriteAdmission>;

  protected abstract undoDescriptionConversionBatch(
    identity: CollabRoomIdentity,
    input: { readonly operationId: string; readonly actorId: string },
  ): Promise<{ readonly kind: "undone" } | { readonly kind: "rejected"; readonly message: string }>;

  /** Queries `WorkspaceStore` for optional markdown seed when waking cold without an HTTP admission. */
  protected abstract getSeedMarkdown(identity: CollabRoomIdentity): Promise<string | null>;

  /** Queries `WorkspaceStore` for optional initial Document title seed when waking cold (ADR-0069). */
  protected getSeedTitle(_identity: CollabRoomIdentity): Promise<string | null> {
    return Promise.resolve(null);
  }

  /** Records this room in `WorkspaceStore`'s `ws_rooms` registry. */
  protected abstract registerRoomWithWorkspace(
    identity: CollabRoomIdentity,
    generation?: number,
  ): Promise<void>;

  /** Updates this room's open/closed connection state in `WorkspaceStore`'s `ws_rooms` registry (ADR-0060). */
  protected abstract setRoomOpenState(identity: CollabRoomIdentity, open: boolean): Promise<void>;

  /** Updates this room's current generation in `WorkspaceStore`'s `ws_rooms` registry (ADR-0069). */
  protected abstract setRoomGeneration(
    identity: CollabRoomIdentity,
    generation: number,
  ): Promise<void>;

  /** Writes the derived markdown snapshot (and optional BodySettled metadata) back to `WorkspaceStore`. */
  protected abstract writeMarkdownSnapshot(
    identity: CollabRoomIdentity,
    markdown: string,
    settled?: CollabBodySettledPayload,
  ): Promise<void>;

  /** Appends a closed Document revision to `WorkspaceStore` (+ R2 when oversized). */
  protected abstract recordRevision(
    identity: CollabRoomIdentity,
    input: CollabRevisionInput,
  ): Promise<CollabRevisionSummary | null>;

  /** Reads a historical Document revision (including R2 overflow) for restore. */
  protected abstract readRevision(
    identity: CollabRoomIdentity,
    revisionId: string,
  ): Promise<CollabRevisionDetail | null>;

  protected now(): number {
    return Date.now();
  }

  protected revisionIdleMs(): number {
    return COLLAB_REVISION_IDLE_MS;
  }

  protected snapshotDebounceMs(): number {
    return COLLAB_SNAPSHOT_DEBOUNCE_MS;
  }

  protected maxStateBytes(): number {
    return COLLAB_MAX_STATE_BYTES;
  }

  protected compactionThresholdBytes(): number {
    return COLLAB_COMPACTION_THRESHOLD_BYTES;
  }

  protected compactionIdleMs(): number {
    return COLLAB_COMPACTION_IDLE_MS;
  }

  /** Emits a structured room state/compaction metric event (observable via Worker logs or test overrides). */
  protected reportRoomMetrics(event: CollabRoomMetricEvent): void {
    console.info(JSON.stringify(event));
  }
}
