// Debounced markdown snapshot back-write, revision closing, idle compaction, and alarm scheduling.
import type { Connection } from "partyserver";
import * as Y from "yjs";

import { revisionContent } from "./revision-update.ts";
import { TaskRoomWriteQueue } from "./room-description-conversion.ts";
import type { CollabBodySettledPayload, CollabRoomIdentity } from "./room-support.ts";
import type { CollabRevisionInput } from "./schema.ts";
import {
  extractMentionReferences,
  extractWorkspaceAttachmentIds,
  type CollabRoomMetricEvent,
} from "./schema.ts";
import type { CollabRevisionPendingState, CollabRoomStorage } from "./server.ts";
import { yDocToMarkdown } from "./server.ts";
import { deriveCollabBodyStats, yDocReadTitle } from "./title-fragment.ts";

export interface RoomSnapshotHost {
  getDocument(): Y.Doc;
  readonly collabStorage: CollabRoomStorage;
  readonly taskWrites: TaskRoomWriteQueue;
  isPurged(): boolean;
  resolveIdentity(): CollabRoomIdentity | null;
  currentGeneration(): number;
  now(): number;
  snapshotDebounceMs(): number;
  revisionIdleMs(): number;
  compactionIdleMs(): number;
  compactionThresholdBytes(): number;
  maxStateBytes(): number;
  writeMarkdownSnapshot(
    identity: CollabRoomIdentity,
    markdown: string,
    settled?: CollabBodySettledPayload,
  ): Promise<void>;
  recordRevision(identity: CollabRoomIdentity, input: CollabRevisionInput): Promise<unknown>;
  compactGenerationIfNeeded(now: number): Promise<boolean>;
  reportRoomMetrics(event: CollabRoomMetricEvent): void;
  getAlarm(): Promise<number | null>;
  setAlarm(target: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  getConnections(): Iterable<Pick<Connection, "id" | "readyState">>;
  setRoomOpenState(identity: CollabRoomIdentity, open: boolean): Promise<void>;
}

/** Single-flight snapshot flushes, revision closing, and idle compaction for one room instance. */
export class RoomSnapshots {
  readonly #host: RoomSnapshotHost;
  readonly revisionWrites: TaskRoomWriteQueue = new TaskRoomWriteQueue();
  #snapshotFlush: Promise<void> | undefined;

  constructor(host: RoomSnapshotHost) {
    this.#host = host;
  }

  async save(): Promise<void> {
    const now = this.#host.now();
    const { stateBytes } = this.#host.collabStorage.compact(this.#host.getDocument(), now);
    this.#emitStateMetric(stateBytes);
    await this.flushIfDirty(now);
    await this.scheduleAlarmForPendingWork(now);
  }

  #revisionDeadline(pending: CollabRevisionPendingState): number | null {
    if (!pending.dirty || pending.lastEditAt === null) return null;
    return Math.min(
      pending.lastEditAt + this.#host.revisionIdleMs(),
      (pending.startedAt ?? pending.lastEditAt) + 30 * 60_000,
    );
  }

  async alarm(): Promise<void> {
    const now = this.#host.now();
    const pending = this.#host.collabStorage.readPendingState();
    if (pending.snapshotDirty) {
      const { stateBytes } = this.#host.collabStorage.compact(this.#host.getDocument(), now);
      this.#emitStateMetric(stateBytes);
      await this.flushIfDirty(now);
    }
    const deadline = this.#revisionDeadline(this.#host.collabStorage.readPendingState());
    if (deadline !== null && now >= deadline) await this.closePendingRevision(now);
    const afterRevision = this.#host.collabStorage.readPendingState();
    if (afterRevision.compactionDirty) {
      const stateBytes = Y.encodeStateAsUpdate(this.#host.getDocument()).byteLength;
      if (stateBytes > this.#host.compactionThresholdBytes()) {
        const hasOpen = this.#countOpenConnections() > 0;
        const idleDue =
          !hasOpen ||
          (afterRevision.lastActivityAt !== null &&
            now >= afterRevision.lastActivityAt + this.#host.compactionIdleMs());
        if (idleDue) {
          await this.#host.compactGenerationIfNeeded(now);
        }
      }
    }
    await this.scheduleAlarmForPendingWork(now);
  }

  async scheduleAlarmForPendingWork(now: number): Promise<void> {
    if (this.#host.isPurged()) return;
    const pending = this.#host.collabStorage.readPendingState();
    let earliest: number | null = null;
    const consider = (target: number) => {
      if (earliest === null || target < earliest) earliest = target;
    };

    if (pending.snapshotDirty) {
      consider(now + this.#host.snapshotDebounceMs());
    }
    const deadline = this.#revisionDeadline(pending);
    if (deadline !== null) consider(deadline);
    if (pending.compactionDirty && pending.lastActivityAt !== null) {
      const stateBytes = Y.encodeStateAsUpdate(this.#host.getDocument()).byteLength;
      if (stateBytes > this.#host.compactionThresholdBytes()) {
        consider(pending.lastActivityAt + this.#host.compactionIdleMs());
      }
    }

    if (earliest === null) return;
    const existing = await this.#host.getAlarm();
    if (existing === null || existing > earliest) {
      await this.#host.setAlarm(earliest);
    }
  }

  reportSizeLimitExceeded(actualBytes: number, maxBytes: number): void {
    const identity = this.#host.resolveIdentity();
    if (!identity) return;
    this.#host.reportRoomMetrics({
      event: "collab_room_size_limit_exceeded",
      workspaceId: identity.workspaceId,
      roomId: identity.roomId,
      entityType: identity.entityType,
      entityId: identity.entityId,
      generation: this.#host.currentGeneration(),
      stateBytes: actualBytes,
      maxStateBytes: maxBytes,
    });
  }

  flushIfDirty(now: number): Promise<void> {
    this.#snapshotFlush ??= this.#writePending(now).finally(() => {
      this.#snapshotFlush = undefined;
    });
    return this.#snapshotFlush;
  }

  async recordStart(): Promise<void> {
    const host = this.#host;
    const identity = host.resolveIdentity();
    if (!identity || host.collabStorage.revisionStartProcessed()) return;
    try {
      const content = revisionContent(host.getDocument(), identity.entityType === "document");
      if (content.body.content?.length) {
        await host.recordRevision(identity, {
          ...content,
          cause: "start",
          restoredFromId: null,
          restoredFromCreatedAt: null,
          editorAccountIds: [],
        });
      }
      host.collabStorage.markRevisionStartProcessed();
    } catch {
      // A transient WorkspaceStore failure must not prevent loading. Retry on the next load.
    }
  }

  async closePendingRevision(now: number): Promise<boolean> {
    return this.revisionWrites.enqueue(() => this.#close(now));
  }

  /** Keep a concurrent restore from becoming the target of Name now. */
  async nameRevision<T>(current: boolean, save: () => Promise<T>): Promise<T> {
    return this.revisionWrites.enqueue(async () => {
      if (current) await this.#close(this.#host.now());
      return save();
    });
  }

  async #close(now: number): Promise<boolean> {
    const host = this.#host;
    const identity = host.resolveIdentity();
    if (!identity) return false;
    await this.flushIfDirty(now);
    const pending = host.collabStorage.readPendingState();
    if (!pending.dirty || host.isPurged()) return false;
    const doc = host.getDocument();
    const content = revisionContent(doc, identity.entityType === "document");
    await host.recordRevision(identity, {
      ...content,
      ...pending.source,
      editorAccountIds: pending.editors,
      editorNames: pending.editorNames,
    });
    if (
      !host.isPurged() &&
      JSON.stringify(content) ===
        JSON.stringify(revisionContent(host.getDocument(), identity.entityType === "document"))
    ) {
      host.collabStorage.consumePendingRevision(now);
    }
    return true;
  }

  /** Close pending work and compact if oversized once the last open socket leaves (ADR-0060/0069). */
  async flushIfRoomEmpty(closingConnectionId?: string): Promise<void> {
    if (this.#countOpenConnections(closingConnectionId) > 0) return;

    // A socket can close while its last messages are still awaiting admission.
    // Keep the revision boundary in the same order as those messages and the next session's edits.
    const now = await this.#host.taskWrites.enqueue(async () => {
      if (this.#host.isPurged() || this.#countOpenConnections(closingConnectionId) > 0) return null;
      const closedAt = this.#host.now();
      const { stateBytes } = this.#host.collabStorage.compact(this.#host.getDocument(), closedAt);
      this.#emitStateMetric(stateBytes);
      await this.flushIfDirty(closedAt);
      await this.closePendingRevision(closedAt);
      return closedAt;
    });
    // Compaction requires an idle write queue. A new connection owns its alarm and open state.
    if (now === null || this.#countOpenConnections(closingConnectionId) > 0) return;
    await this.#host.compactGenerationIfNeeded(now);
    if (this.#countOpenConnections(closingConnectionId) > 0) return;
    const pending = this.#host.collabStorage.readPendingState();
    if (pending.dirty || pending.snapshotDirty) {
      await this.scheduleAlarmForPendingWork(this.#host.now());
    } else {
      await this.#host.deleteAlarm();
    }
    if (this.#countOpenConnections(closingConnectionId) > 0) return;
    const identity = this.#host.resolveIdentity();
    if (identity) await this.#host.setRoomOpenState(identity, false);
  }

  #countOpenConnections(closingConnectionId?: string): number {
    let remainingOpen = 0;
    for (const conn of this.#host.getConnections()) {
      if (closingConnectionId !== undefined && conn.id === closingConnectionId) continue;
      if (conn.readyState === 1) remainingOpen += 1;
    }
    return remainingOpen;
  }

  #emitStateMetric(stateBytes: number): void {
    const identity = this.#host.resolveIdentity();
    if (!identity) return;
    this.#host.reportRoomMetrics({
      event: "collab_room_state",
      workspaceId: identity.workspaceId,
      roomId: identity.roomId,
      entityType: identity.entityType,
      entityId: identity.entityId,
      generation: this.#host.currentGeneration(),
      stateBytes,
      maxStateBytes: this.#host.maxStateBytes(),
    });
  }

  async #writePending(now: number): Promise<void> {
    const host = this.#host;
    const identity = host.resolveIdentity();
    if (!identity) return;
    const isDocument = identity.entityType === "document";
    const readMarkdown = () => yDocToMarkdown(host.getDocument());
    const readTitle = () => yDocReadTitle(host.getDocument());

    while (!host.isPurged() && host.collabStorage.readPendingState().snapshotDirty) {
      const pending = host.collabStorage.readPendingState();
      const markdown = readMarkdown();
      const title = isDocument ? readTitle() : undefined;
      const attachmentIds = extractWorkspaceAttachmentIds(markdown, identity.workspaceId);
      const mentions = extractMentionReferences(host.getDocument());
      const settled: CollabBodySettledPayload = isDocument
        ? {
            markdown,
            ...(title !== undefined && { title }),
            ...deriveCollabBodyStats(host.getDocument(), markdown),
            lastEditedBy: pending.lastEditorAccountId,
            lastEditedAt: pending.lastEditAt ?? now,
            attachmentIds,
            mentions,
          }
        : {
            markdown,
            attachmentIds,
            mentions,
          };
      await host.writeMarkdownSnapshot(identity, markdown, settled);
      // Updates can arrive while the WorkspaceStore write is in flight.
      const unchanged = markdown === readMarkdown() && (!isDocument || title === readTitle());
      if (!host.isPurged() && unchanged) {
        host.collabStorage.markSnapshotFlushed(now);
      }
    }
  }
}
