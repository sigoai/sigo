import { openDurableObjectSqliteStore } from "@sigo/sqlite-store";
import type { Connection, ConnectionContext, WSMessage } from "partyserver";
import type { CallbackOptions } from "y-partyserver";
import * as Y from "yjs";

import {
  bindSharedDocListeners,
  compactRoomGeneration,
  createCollabSharedDoc,
} from "./room-compaction.ts";
import {
  admitRoomConnection,
  closeAllRoomSockets,
  disconnectRoomMemberSockets,
  handleRoomFetch,
  setRoomEntityDeletedSockets,
  updateRoomMemberRoleSockets,
} from "./room-connect.ts";
import { readDocumentEdit, saveDocumentEdit, type DocumentEditHost } from "./room-document-edit.ts";
import { CollabRoomHooks } from "./room-hooks.ts";
import { handleRoomMessage } from "./room-message.ts";
import { restoreCollabRevision } from "./room-revisions.ts";
import { RoomSnapshots } from "./room-snapshots.ts";
import {
  adaptStorage,
  readConnectionState,
  type CollabConnectionState,
  type CollabMemberRole,
  type CollabRoomIdentity,
  type RestoreCollabRevisionResult,
} from "./room-support.ts";
import {
  COLLAB_INITIAL_GENERATION,
  COLLAB_SCHEMA_VERSION,
  COLLAB_SNAPSHOT_DEBOUNCE_MS,
  parseCollabRoomId,
  parseCollabRoomObjectName,
  type CollabRoomStats,
  type SaveDocumentEditInput,
  type SaveDocumentEditResult,
  type CollabWireMessage,
} from "./schema.ts";
import { CollabRoomStorage } from "./server.ts";

// Durable Object base class for `CollabRoom` built on `y-partyserver` with WebSocket hibernation,
// write-before-broadcast SQLite durability, 512 KB cap enforcement, self-admission, one-time markdown seeding,
// debounced markdown snapshot back-write, and 5-minute/empty Description revision closing (ADR-0060).

export abstract class BaseCollabRoom<
  Env extends Cloudflare.Env = Cloudflare.Env,
> extends CollabRoomHooks<Env> {
  static override options: { hibernate?: boolean } = { hibernate: true };
  static override callbackOptions: CallbackOptions = {
    debounceWait: COLLAB_SNAPSHOT_DEBOUNCE_MS,
    debounceMaxWait: 10_000,
  };

  protected readonly roomEnv: Env;
  private readonly collabStorage: CollabRoomStorage;
  private readonly snapshots: RoomSnapshots;
  private readonly pendingHandoffs = new Map<string, CollabConnectionState>();
  private pendingSeedMarkdown: string | null | undefined = undefined;
  private pendingSeedTitle: string | null | undefined = undefined;
  private roomGeneration = COLLAB_INITIAL_GENERATION;
  private disposeDocListeners: (() => void) | undefined = undefined;
  private purged = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.roomEnv = env;
    this.collabStorage = new CollabRoomStorage(
      openDurableObjectSqliteStore(adaptStorage(ctx.storage)),
    );
    this.snapshots = new RoomSnapshots({
      getDocument: () => this.document,
      collabStorage: this.collabStorage,
      isPurged: () => this.purged,
      resolveIdentity: () => this.resolveIdentity(),
      currentGeneration: () => this.roomGeneration,
      now: () => this.now(),
      snapshotDebounceMs: () => this.snapshotDebounceMs(),
      revisionIdleMs: () => this.revisionIdleMs(),
      compactionIdleMs: () => this.compactionIdleMs(),
      compactionThresholdBytes: () => this.compactionThresholdBytes(),
      maxStateBytes: () => this.maxStateBytes(),
      writeMarkdownSnapshot: (identity, markdown, settled) =>
        this.writeMarkdownSnapshot(identity, markdown, settled),
      recordRevision: (identity, input) => this.recordRevision(identity, input),
      compactGenerationIfNeeded: (now) => this.compactGenerationIfNeeded(now),
      reportRoomMetrics: (event) => this.reportRoomMetrics(event),
      getAlarm: () => this.ctx.storage.getAlarm(),
      setAlarm: (target) => this.ctx.storage.setAlarm(target),
      deleteAlarm: () => this.ctx.storage.deleteAlarm(),
      getConnections: () => this.getConnections(),
      setRoomOpenState: (identity, open) => this.setRoomOpenState(identity, open),
    });
  }

  protected resolveIdentity(): CollabRoomIdentity | null {
    let rawName: string;
    try {
      rawName = this.name;
    } catch {
      return null;
    }
    const parsedName = parseCollabRoomObjectName(rawName);
    if (!parsedName) return null;
    const parsedRoom = parseCollabRoomId(parsedName.roomId);
    if (!parsedRoom) return null;
    return {
      workspaceId: parsedName.workspaceId,
      roomId: parsedName.roomId,
      entityType: parsedRoom.entityType,
      bodyKind: parsedRoom.bodyKind,
      entityId: parsedRoom.entityId,
    };
  }

  private sendWireMessage(connection: Connection, message: CollabWireMessage): void {
    this.sendCustomMessage(connection, JSON.stringify(message));
  }

  override async fetch(request: Request): Promise<Response> {
    return handleRoomFetch(
      {
        pendingHandoffs: this.pendingHandoffs,
        resolveIdentity: () => this.resolveIdentity(),
        authenticateRequest: (req) => this.authenticateRequest(req),
        admitMember: (identity, accountId) => this.admitMember(identity, accountId),
        registerRoomWithWorkspace: (identity, gen) => this.registerRoomWithWorkspace(identity, gen),
        setRoomOpenState: (identity, open) => this.setRoomOpenState(identity, open),
        getStoredGeneration: () => this.collabStorage.getGeneration(),
        setPendingSeedMarkdownIfUnset: (seedMarkdown) => {
          if (this.pendingSeedMarkdown === undefined) {
            this.pendingSeedMarkdown = seedMarkdown;
          }
        },
        setPendingSeedTitleIfUnset: (seedTitle) => {
          if (this.pendingSeedTitle === undefined) {
            this.pendingSeedTitle = seedTitle;
          }
        },
        forwardFetch: (req) => super.fetch(req),
      },
      request,
    );
  }

  override async onLoad(): Promise<void> {
    this.purged = false;
    this.collabStorage.ensureMigrated(() => this.now());
    const loaded = this.collabStorage.loadIntoDoc(this.document);
    this.roomGeneration = loaded.generation;
    if (loaded.hasPersistedState || loaded.seeded) {
      if (loaded.schemaVersion < COLLAB_SCHEMA_VERSION) {
        this.collabStorage.migrateSchemaIfNeeded(this.document, this.now());
      }
      this.pendingSeedMarkdown = null;
      this.pendingSeedTitle = null;
      return;
    }

    const identity = this.resolveIdentity();
    if (!identity) return;

    const seedMarkdown =
      this.pendingSeedMarkdown !== undefined
        ? this.pendingSeedMarkdown
        : await this.getSeedMarkdown(identity);
    const seedTitle =
      this.pendingSeedTitle !== undefined
        ? this.pendingSeedTitle
        : await this.getSeedTitle(identity);
    this.pendingSeedMarkdown = null;
    this.pendingSeedTitle = null;

    const hasSeedMarkdown = seedMarkdown !== null && seedMarkdown.trim().length > 0;
    const hasSeedTitle = seedTitle !== null && seedTitle.trim().length > 0;
    if (hasSeedMarkdown || hasSeedTitle) {
      this.collabStorage.seedOnce(
        this.document,
        { markdown: seedMarkdown, title: seedTitle },
        this.now(),
        null,
        this.maxStateBytes(),
      );
    }
  }

  override onConnect(connection: Connection, ctx: ConnectionContext): void {
    const admitted = admitRoomConnection(
      {
        pendingHandoffs: this.pendingHandoffs,
        currentGeneration: () => this.roomGeneration,
        getConnections: () => this.getConnections(),
        sendWireMessage: (conn, msg) => this.sendWireMessage(conn, msg),
      },
      connection,
      ctx,
    );
    if (admitted) {
      void super.onConnect(connection, ctx);
    }
  }

  override isReadOnly(connection: Connection): boolean {
    const state = readConnectionState(connection);
    if (!state) return true;
    return state.role === "guest" || state.entityDeleted === true;
  }

  override handleMessage(connection: Connection, message: WSMessage): void {
    handleRoomMessage(
      {
        getDocument: () => this.document,
        collabStorage: this.collabStorage,
        currentGeneration: () => this.roomGeneration,
        isReadOnly: (conn) => this.isReadOnly(conn),
        sendWireMessage: (conn, wire) => this.sendWireMessage(conn, wire),
        maxStateBytes: () => this.maxStateBytes(),
        now: () => this.now(),
        scheduleAlarm: (now) => this.snapshots.scheduleAlarmForPendingWork(now),
        onSizeLimitExceeded: (actualBytes, maxBytes) => {
          const identity = this.resolveIdentity();
          if (!identity) return;
          this.reportRoomMetrics({
            event: "collab_room_size_limit_exceeded",
            workspaceId: identity.workspaceId,
            roomId: identity.roomId,
            entityType: identity.entityType,
            entityId: identity.entityId,
            generation: this.roomGeneration,
            stateBytes: actualBytes,
            maxStateBytes: maxBytes,
          });
        },
      },
      connection,
      message,
      (conn, raw) => super.handleMessage(conn, raw),
    );
  }

  override async onSave(): Promise<void> {
    if (this.purged) return;
    await this.snapshots.save();
  }

  override async onClose(
    connection: Connection,
    code: number,
    reason: string,
    wasClean: boolean,
  ): Promise<void> {
    await super.onClose(connection, code, reason, wasClean);
    if (this.purged) return;
    await this.snapshots.flushIfRoomEmpty(connection.id);
  }

  override async onAlarm(): Promise<void> {
    if (this.purged) return;
    await this.snapshots.alarm();
  }

  private replaceLiveDocument(flattenedState: Uint8Array, nextGeneration: number): void {
    const previousDoc = this.document;
    this.disposeDocListeners?.();
    const nextDoc = createCollabSharedDoc();
    if (flattenedState.byteLength > 0) {
      Y.applyUpdate(nextDoc, flattenedState, "collab-generation-compact");
    }
    this.disposeDocListeners = bindSharedDocListeners(nextDoc, {
      getConnections: () => this.getConnections(),
      onSave: () => this.onSave(),
      debounceWaitMs: this.snapshotDebounceMs(),
      debounceMaxWaitMs: 10_000,
    });
    Reflect.set(this, "document", nextDoc);
    this.roomGeneration = nextGeneration;
    previousDoc.awareness.destroy();
    previousDoc.destroy();
  }

  private async compactGenerationIfNeeded(now: number): Promise<boolean> {
    const result = await compactRoomGeneration(
      {
        getDocument: () => this.document,
        collabStorage: this.collabStorage,
        resolveIdentity: () => this.resolveIdentity(),
        currentGeneration: () => this.roomGeneration,
        maxStateBytes: () => this.maxStateBytes(),
        compactionThresholdBytes: () => this.compactionThresholdBytes(),
        getConnections: () => this.getConnections(),
        sendWireMessage: (conn, msg) => this.sendWireMessage(conn, msg),
        replaceLiveDocument: (state, nextGen) => this.replaceLiveDocument(state, nextGen),
        setRoomGeneration: (identity, gen) => this.setRoomGeneration(identity, gen),
        setRoomOpenState: (identity, open) => this.setRoomOpenState(identity, open),
        reportRoomMetrics: (event) => this.reportRoomMetrics(event),
      },
      now,
    );
    return result.compacted;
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
    this.roomGeneration = COLLAB_INITIAL_GENERATION;
    this.pendingSeedMarkdown = undefined;
    this.pendingSeedTitle = undefined;
  }

  /**
   * Restores a historical Description revision by applying a new forward Yjs update that replaces the
   * document's rich-text fragment, without rewriting history, and records a new Description revision.
   */
  async restoreRevision(input: {
    readonly revisionId: string;
    readonly actorAccountId: string;
    readonly actorName?: string | null | undefined;
  }): Promise<RestoreCollabRevisionResult> {
    await this.__unsafe_ensureInitialized();
    return restoreCollabRevision(
      {
        document: this.document,
        collabStorage: this.collabStorage,
        resolveIdentity: () => this.resolveIdentity(),
        readRevision: (identity, revisionId) => this.readRevision(identity, revisionId),
        maxStateBytes: () => this.maxStateBytes(),
        now: () => this.now(),
        flushMarkdownSnapshotIfDirty: (now) => this.snapshots.flushIfDirty(now),
        recordRevision: (identity, record) => this.recordRevision(identity, record),
      },
      input,
    );
  }

  /** Returns the live detached editor base, including the opaque Yjs block anchors. */
  async readDocumentEdit(accountId: string): Promise<{ base: string; markdown: string } | null> {
    await this.__unsafe_ensureInitialized();
    return readDocumentEdit(this.documentEditHost(), accountId);
  }

  /** Checks and applies the detached edit without yielding between live comparison and append. */
  async saveDocumentEdit(
    accountId: string,
    input: SaveDocumentEditInput,
  ): Promise<SaveDocumentEditResult> {
    await this.__unsafe_ensureInitialized();
    return saveDocumentEdit(this.documentEditHost(), accountId, input);
  }

  private documentEditHost(): DocumentEditHost {
    return {
      document: this.document,
      collabStorage: this.collabStorage,
      isPurged: () => this.purged,
      resolveIdentity: () => this.resolveIdentity(),
      admitMember: (identity, accountId) => this.admitMember(identity, accountId),
      registerRoomWithWorkspace: (identity) => this.registerRoomWithWorkspace(identity),
      maxStateBytes: () => this.maxStateBytes(),
      now: () => this.now(),
      scheduleAlarm: (now) => this.snapshots.scheduleAlarmForPendingWork(now),
    };
  }

  /** Reports whether this room currently has persisted Yjs state in SQLite. */
  async hasPersistedState(): Promise<boolean> {
    if (this.purged) return false;
    return this.collabStorage.hasPersistedData();
  }
}

export type {
  CollabAdmissionResult,
  CollabBodySettledPayload,
  CollabMemberRole,
  CollabRoomIdentity,
  RestoreCollabRevisionResult,
} from "./room-support.ts";
