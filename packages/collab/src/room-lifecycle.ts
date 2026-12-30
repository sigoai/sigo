import type { Connection } from "partyserver";

import {
  closeAllRoomSockets,
  disconnectRoomMemberSockets,
  setRoomEntityDeletedSockets,
  updateRoomMemberRoleSockets,
} from "./room-connect.ts";
import { TaskRoomWriteQueue } from "./room-description-conversion.ts";
import type { DocumentEditHost } from "./room-document-edit.ts";
import { CollabRoomHooks } from "./room-hooks.ts";
import type { RoomSnapshots } from "./room-snapshots.ts";
import type { CollabMemberRole, CollabRoomIdentity } from "./room-support.ts";
import {
  applyTaskEdit,
  type TaskEdit,
  type TaskEditResult,
  type TaskEditHost,
} from "./room-task-edit.ts";
import type { CollabRoomStats, CollabWireMessage } from "./schema.ts";
import type { CollabRoomStorage } from "./server.ts";

/** Room RPCs used by WorkspaceStore for the room and its connected members. */
export abstract class CollabRoomLifecycle<Env extends Cloudflare.Env> extends CollabRoomHooks<Env> {
  protected abstract readonly collabStorage: CollabRoomStorage;
  protected abstract readonly snapshots: RoomSnapshots;
  protected abstract resolveIdentity(): CollabRoomIdentity | null;
  protected abstract resetRoomSeed(): void;
  protected abstract sendWireMessage(connection: Connection, message: CollabWireMessage): void;
  protected purged = false;

  protected abstract rpcHost(): DocumentEditHost;
  protected readonly taskWrites: TaskRoomWriteQueue = new TaskRoomWriteQueue();

  protected taskRoomWriteReservation(): ((accountId: string) => Promise<boolean>) | undefined {
    const identity = this.resolveIdentity();
    return identity?.entityType === "task"
      ? async (accountId: string) => {
          return (
            !this.purged &&
            !this.collabStorage.descriptionConversions.preparedUndoId() &&
            !this.collabStorage.taskEdits.read() &&
            this.reserveBodyWrite(identity, accountId)
          );
        }
      : undefined;
  }

  protected hasTaskEditReceipt(
    _identity: CollabRoomIdentity,
    _mutationId: string,
    _accountId: string,
  ): Promise<boolean> {
    return Promise.resolve(false);
  }

  protected async withTaskEdit<T>(
    input: TaskEdit,
    commit: () => Promise<T>,
  ): Promise<TaskEditResult<T>> {
    await this.__unsafe_ensureInitialized();
    return this.taskWrites.enqueue(() => applyTaskEdit(this.taskEditHost(), input, commit));
  }

  protected taskEditHost(): TaskEditHost {
    return {
      ...this.rpcHost(),
      snapshots: this.snapshots,
      storage: this.ctx.storage,
      hasReceipt: (identity, mutationId, accountId) =>
        this.hasTaskEditReceipt(identity, mutationId, accountId),
    };
  }

  /** Returns observable room generation, Yjs state size, and compaction stats. */
  async getRoomStats(): Promise<CollabRoomStats> {
    await this.__unsafe_ensureInitialized();
    let openConnections = 0;
    for (const conn of this.getConnections()) {
      if (conn.readyState === 1) openConnections += 1;
    }
    return this.collabStorage.readStats(this.document, {
      maxStateBytes: this.maxStateBytes(),
      compactionThresholdBytes: this.compactionThresholdBytes(),
      openConnections,
    });
  }

  /** Closes every open socket belonging to `accountId` (invoked by `WorkspaceStore` on member removal). */
  async disconnectMember(accountId: string, reason: string): Promise<number> {
    await this.__unsafe_ensureInitialized();
    const closed = disconnectRoomMemberSockets(this.getConnections(), accountId, reason);
    if (closed > 0) {
      await this.snapshots.flushIfRoomEmpty();
    }
    return closed;
  }

  /** Updates the live role on every open socket belonging to `accountId` (switches read/write immediately). */
  async updateMemberRole(accountId: string, nextRole: CollabMemberRole): Promise<number> {
    await this.__unsafe_ensureInitialized();
    return updateRoomMemberRoleSockets(this.getConnections(), accountId, nextRole, (conn, msg) =>
      this.sendWireMessage(conn, msg),
    );
  }

  /**
   * Switches every open socket in this room to read-only on Document soft-delete, or restores
   * writeability (respecting Guest roles) on restore without closing sockets with `4404` (ADR-0069).
   */
  async setEntityDeleted(deleted: boolean): Promise<number> {
    await this.__unsafe_ensureInitialized();
    if (deleted) {
      this.collabStorage.compact(this.document, this.now());
    }
    return setRoomEntityDeletedSockets(this.getConnections(), deleted, (conn, msg) =>
      this.sendWireMessage(conn, msg),
    );
  }

  /** Closes every open socket in this room while preserving persisted Yjs state (soft-delete). */
  async closeAllConnections(reason: string): Promise<number> {
    await this.__unsafe_ensureInitialized();
    const closed = closeAllRoomSockets(this.getConnections(), 4404, reason);
    if (closed > 0) {
      const now = this.now();
      this.collabStorage.compact(this.document, now);
      await this.snapshots.flushIfDirty(now);
      await this.snapshots.closePendingRevision(now);
      if (!this.collabStorage.descriptionConversions.preparedUndoId())
        await this.ctx.storage.deleteAlarm();
    }
    const identity = this.resolveIdentity();
    if (identity) {
      await this.setRoomOpenState(identity, false);
    }
    return closed;
  }

  /** Closes every socket and permanently erases all SQLite state for this room (entity/Workspace purge). */
  async purgeStorage(): Promise<void> {
    this.purged = true;
    closeAllRoomSockets(this.getConnections(), 4404, "room_purged");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.collabStorage.resetMigrationFlag();
    this.resetRoomSeed();
  }

  /** Reports whether this room currently has persisted Yjs state in SQLite. */
  async hasPersistedState(): Promise<boolean> {
    if (this.purged) return false;
    return this.collabStorage.hasPersistedData();
  }
}
