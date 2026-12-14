// Debounced markdown snapshot back-write, revision closing, and idle alarm scheduling for a collab room.
import type { Connection } from "partyserver";
import type * as Y from "yjs";

import type { CollabBodySettledPayload, CollabRoomIdentity } from "./room-support.ts";
import type { CollabRoomStorage } from "./server.ts";
import { yDocToMarkdown } from "./server.ts";
import { deriveCollabBodyStats, yDocReadTitle } from "./title-fragment.ts";

export interface RoomSnapshotHost {
  readonly document: Y.Doc;
  readonly collabStorage: CollabRoomStorage;
  isPurged(): boolean;
  resolveIdentity(): CollabRoomIdentity | null;
  now(): number;
  snapshotDebounceMs(): number;
  revisionIdleMs(): number;
  writeMarkdownSnapshot(
    identity: CollabRoomIdentity,
    markdown: string,
    settled?: CollabBodySettledPayload,
  ): Promise<void>;
  recordRevision(
    identity: CollabRoomIdentity,
    input: {
      readonly markdown: string;
      readonly editorAccountIds: readonly string[];
      readonly editorNames?: Readonly<Record<string, string>> | undefined;
    },
  ): Promise<unknown>;
  getAlarm(): Promise<number | null>;
  setAlarm(target: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  getConnections(): Iterable<Connection>;
  setRoomOpenState(identity: CollabRoomIdentity, open: boolean): Promise<void>;
}

/** Single-flight snapshot flushes and revision closing for one room instance. */
export class RoomSnapshots {
  readonly #host: RoomSnapshotHost;
  #snapshotFlush: Promise<void> | undefined;

  constructor(host: RoomSnapshotHost) {
    this.#host = host;
  }

  async save(): Promise<void> {
    const now = this.#host.now();
    this.#host.collabStorage.compact(this.#host.document, now);
    await this.flushIfDirty(now);
    await this.scheduleAlarmForPendingWork(now);
  }

  async alarm(): Promise<void> {
    const now = this.#host.now();
    const pending = this.#host.collabStorage.readPendingState();
    if (pending.snapshotDirty) {
      this.#host.collabStorage.compact(this.#host.document, now);
      await this.flushIfDirty(now);
    }
    const refreshed = this.#host.collabStorage.readPendingState();
    if (refreshed.dirty && refreshed.lastEditAt !== null) {
      if (now >= refreshed.lastEditAt + this.#host.revisionIdleMs()) {
        await this.closePendingRevision(now);
      } else {
        await this.#host.setAlarm(refreshed.lastEditAt + this.#host.revisionIdleMs());
      }
    }
  }

  async scheduleAlarmForPendingWork(now: number): Promise<void> {
    if (this.#host.isPurged()) return;
    const pending = this.#host.collabStorage.readPendingState();
    if (pending.snapshotDirty) {
      const target = now + this.#host.snapshotDebounceMs();
      const existing = await this.#host.getAlarm();
      if (existing === null || existing > target) {
        await this.#host.setAlarm(target);
      }
      return;
    }
    if (pending.dirty && pending.lastEditAt !== null) {
      await this.#host.setAlarm(pending.lastEditAt + this.#host.revisionIdleMs());
    }
  }

  flushIfDirty(now: number): Promise<void> {
    this.#snapshotFlush ??= this.#writePending(now).finally(() => {
      this.#snapshotFlush = undefined;
    });
    return this.#snapshotFlush;
  }

  async closePendingRevision(now: number): Promise<boolean> {
    const identity = this.#host.resolveIdentity();
    if (!identity) return false;
    await this.flushIfDirty(now);
    const consumed = this.#host.collabStorage.consumePendingRevision(now);
    if (!consumed) return false;
    const markdown = yDocToMarkdown(this.#host.document);
    await this.#host.recordRevision(identity, {
      markdown,
      editorAccountIds: consumed.editors,
      editorNames: consumed.editorNames,
    });
    return true;
  }

  /** Close pending work once the last open socket leaves (ADR-0060). */
  async flushIfRoomEmpty(closingConnectionId?: string): Promise<void> {
    let remainingOpen = 0;
    for (const conn of this.#host.getConnections()) {
      if (closingConnectionId !== undefined && conn.id === closingConnectionId) continue;
      if (conn.readyState === 1) remainingOpen += 1;
    }
    if (remainingOpen > 0) return;

    const now = this.#host.now();
    this.#host.collabStorage.compact(this.#host.document, now);
    await this.flushIfDirty(now);
    await this.closePendingRevision(now);
    await this.#host.deleteAlarm();
    const identity = this.#host.resolveIdentity();
    if (identity) await this.#host.setRoomOpenState(identity, false);
  }

  async #writePending(now: number): Promise<void> {
    const host = this.#host;
    const identity = host.resolveIdentity();
    if (!identity) return;
    const isDocument = identity.entityType === "document";
    const readMarkdown = () => yDocToMarkdown(host.document);
    const readTitle = () => yDocReadTitle(host.document);

    while (!host.isPurged() && host.collabStorage.readPendingState().snapshotDirty) {
      const pending = host.collabStorage.readPendingState();
      const markdown = readMarkdown();
      const title = isDocument ? readTitle() : undefined;
      const settled: CollabBodySettledPayload | undefined = isDocument
        ? {
            markdown,
            ...(title !== undefined && { title }),
            ...deriveCollabBodyStats(host.document, markdown),
            lastEditedBy: pending.lastEditorAccountId,
            lastEditedAt: pending.lastEditAt ?? now,
          }
        : undefined;
      await host.writeMarkdownSnapshot(identity, markdown, settled);
      // Updates can arrive while the WorkspaceStore write is in flight.
      const unchanged = markdown === readMarkdown() && (!isDocument || title === readTitle());
      if (!host.isPurged() && unchanged) {
        host.collabStorage.markSnapshotFlushed(now);
      }
    }
  }
}
