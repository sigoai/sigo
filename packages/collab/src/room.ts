import { openDurableObjectSqliteStore } from "@sigo/sqlite-store";
import type { Connection, ConnectionContext, WSMessage } from "partyserver";
import type { CallbackOptions } from "y-partyserver";
import * as Y from "yjs";

import {
  bindSharedDocListeners,
  compactRoomGeneration,
  createCollabSharedDoc,
} from "./room-compaction.ts";
import { admitRoomConnection, handleRoomFetch } from "./room-connect.ts";
import {
  changeDescriptionConversion,
  resumeDescriptionConversionUndo,
} from "./room-description-conversion.ts";
import { readDocumentEdit, saveDocumentEdit, type DocumentEditHost } from "./room-document-edit.ts";
import { CollabRoomLifecycle } from "./room-lifecycle.ts";
import { handleRoomMessage } from "./room-message.ts";
import {
  syncOfflineRoomState,
  type SyncOfflineRoomStateResult,
  type OfflineSyncRoomHost,
} from "./room-offline-sync.ts";
import { restoreCollabRevision, type RestoreRevisionInput } from "./room-revisions.ts";
import { RoomSnapshots } from "./room-snapshots.ts";
import {
  adaptStorage,
  loadCollabRoomState,
  readConnectionState,
  type CollabConnectionState,
  type CollabRoomIdentity,
  type RestoreCollabRevisionResult,
} from "./room-support.ts";
import { finishTaskEdit } from "./room-task-edit.ts";
import {
  COLLAB_INITIAL_GENERATION,
  COLLAB_SNAPSHOT_DEBOUNCE_MS,
  parseCollabRoomId,
  parseCollabRoomObjectName,
  type CollabRoomSyncRequest,
  type SaveDocumentEditInput,
  type SaveDocumentEditResult,
  type CollabWireMessage,
} from "./schema.ts";
import { CollabRoomStorage } from "./server.ts";
import type {
  DescriptionConversionRequest,
  DescriptionConversionResponse,
} from "./task-description-conversion-contract.ts";

// Durable Object base class for `CollabRoom` built on `y-partyserver` with WebSocket hibernation,
// write-before-broadcast SQLite durability, 512 KB cap enforcement, self-admission, one-time markdown seeding,
// debounced markdown snapshot back-write, and Document revision boundaries (ADR-0121).

export abstract class BaseCollabRoom<
  Env extends Cloudflare.Env = Cloudflare.Env,
> extends CollabRoomLifecycle<Env> {
  static override options: { hibernate?: boolean } = { hibernate: true };
  static override callbackOptions: CallbackOptions = {
    debounceWait: COLLAB_SNAPSHOT_DEBOUNCE_MS,
    debounceMaxWait: 10_000,
  };

  protected readonly roomEnv: Env;
  protected readonly collabStorage: CollabRoomStorage;
  protected readonly snapshots: RoomSnapshots;
  private readonly pendingHandoffs = new Map<string, CollabConnectionState>();
  private pendingSeedMarkdown: string | null | undefined = undefined;
  private pendingSeedTitle: string | null | undefined = undefined;
  private roomGeneration = COLLAB_INITIAL_GENERATION;
  private disposeDocListeners: (() => void) | undefined = undefined;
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
      deleteAlarm: async () => {
        if (
          !this.collabStorage.descriptionConversions.preparedUndoId() &&
          !this.collabStorage.taskEdits.read()
        )
          await this.ctx.storage.deleteAlarm();
      },
      getConnections: () => this.getConnections(),
      setRoomOpenState: (identity, open) => this.setRoomOpenState(identity, open),
    });
  }

  protected override resolveIdentity(): CollabRoomIdentity | null {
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

  protected override sendWireMessage(connection: Connection, message: CollabWireMessage): void {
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
    this.roomGeneration = await loadCollabRoomState({
      document: this.document,
      collabStorage: this.collabStorage,
      resolveIdentity: () => this.resolveIdentity(),
      pendingSeedMarkdown: this.pendingSeedMarkdown,
      pendingSeedTitle: this.pendingSeedTitle,
      clearPendingSeeds: () => {
        this.pendingSeedMarkdown = null;
        this.pendingSeedTitle = null;
      },
      getSeedMarkdown: (identity) => this.getSeedMarkdown(identity),
      getSeedTitle: (identity) => this.getSeedTitle(identity),
      now: () => this.now(),
      maxStateBytes: () => this.maxStateBytes(),
    });
    await this.snapshots.recordStart();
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
    return !state || state.role === "guest" || state.entityDeleted === true;
  }

  override handleMessage(connection: Connection, message: WSMessage): void {
    const reserveWrite = this.taskRoomWriteReservation();
    const handle = async () => {
      const state = readConnectionState(connection);
      const identity = this.resolveIdentity();
      if (!state || !identity) return connection.close(1008, "invalid_session");
      const admission = await this.admitMember(identity, state.accountId);
      if (!admission.allowed || admission.role !== state.role)
        return connection.close(1013, "membership_changed");
      return handleRoomMessage(
        {
          getDocument: () => this.document,
          collabStorage: this.collabStorage,
          currentGeneration: () => this.roomGeneration,
          isReadOnly: (conn) => this.isReadOnly(conn),
          reserveWrite,
          sendWireMessage: (conn, wire) => this.sendWireMessage(conn, wire),
          maxStateBytes: () => this.maxStateBytes(),
          now: () => this.now(),
          scheduleAlarm: (now) => this.snapshots.scheduleAlarmForPendingWork(now),
          onSizeLimitExceeded: (actualBytes, maxBytes) =>
            this.snapshots.reportSizeLimitExceeded(actualBytes, maxBytes),
        },
        connection,
        message,
        (conn, raw) => super.handleMessage(conn, raw),
      );
    };
    this.ctx.waitUntil(
      this.taskWrites.enqueue(handle).catch(() => connection.close(1013, "room_write_unavailable")),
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
    const identity = this.resolveIdentity();
    if (
      identity?.entityType === "task" &&
      this.collabStorage.descriptionConversions.preparedUndoId()
    ) {
      await this.taskWrites.enqueue(() =>
        resumeDescriptionConversionUndo(this.descriptionConversionHost(identity)),
      );
    }
    if (identity?.entityType === "task" && this.collabStorage.taskEdits.read()) {
      await this.taskWrites.enqueue(() => finishTaskEdit(this.taskEditHost()));
    }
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

  protected async compactGenerationIfNeeded(now: number, force = false): Promise<boolean> {
    if (
      this.taskWrites.busy ||
      this.collabStorage.descriptionConversions.preparedUndoId() ||
      this.collabStorage.taskEdits.read()
    )
      return false;
    const result = await compactRoomGeneration(
      {
        ...this.rpcHost(),
        compactionThresholdBytes: () => this.compactionThresholdBytes(),
        getConnections: () => this.getConnections(),
        sendWireMessage: (conn, msg) => this.sendWireMessage(conn, msg),
        loadCommentPositions: (identity) => this.loadCommentPositions(identity),
        replaceLiveDocument: (state, nextGen) => this.replaceLiveDocument(state, nextGen),
        setRoomGeneration: (identity, gen) => this.setRoomGeneration(identity, gen),
        setRoomOpenState: (identity, open) => this.setRoomOpenState(identity, open),
        reportRoomMetrics: (event) => this.reportRoomMetrics(event),
      },
      now,
      { force },
    );
    return result.compacted;
  }

  protected override resetRoomSeed(): void {
    this.roomGeneration = COLLAB_INITIAL_GENERATION;
    this.pendingSeedMarkdown = undefined;
    this.pendingSeedTitle = undefined;
  }

  /** Restores a revision with a forward update that preserves stationary blocks. */
  async restoreRevision(input: RestoreRevisionInput): Promise<RestoreCollabRevisionResult> {
    await this.__unsafe_ensureInitialized();
    const reserveWrite = this.taskRoomWriteReservation();
    const restore = () =>
      this.snapshots.revisionWrites.enqueue(() =>
        restoreCollabRevision(
          {
            document: this.document,
            collabStorage: this.collabStorage,
            resolveIdentity: () => this.resolveIdentity(),
            readRevision: (identity, revisionId) => this.readRevision(identity, revisionId),
            reserveWrite,
            isPurged: () => this.purged,
            maxStateBytes: () => this.maxStateBytes(),
            now: () => this.now(),
            scheduleAlarm: (now) => this.snapshots.scheduleAlarmForPendingWork(now),
            flushMarkdownSnapshotIfDirty: (now) => this.snapshots.flushIfDirty(now),
            recordRevision: (identity, record) => this.recordRevision(identity, record),
          },
          input,
        ),
      );
    return reserveWrite ? this.taskWrites.enqueue(restore) : restore();
  }

  /** Returns the live detached editor base, including the opaque Yjs block anchors. */
  async readDocumentEdit(accountId: string): Promise<{ base: string; markdown: string } | null> {
    await this.__unsafe_ensureInitialized();
    return readDocumentEdit(this.rpcHost(), accountId);
  }

  /** Checks and applies the detached edit without yielding between live comparison and append. */
  async saveDocumentEdit(
    accountId: string,
    input: SaveDocumentEditInput,
  ): Promise<SaveDocumentEditResult> {
    await this.__unsafe_ensureInitialized();
    return saveDocumentEdit(this.rpcHost(), accountId, input);
  }

  /** Performs an incremental state-vector offline sync against the room's live Yjs state. */
  async syncOfflineState(
    accountId: string,
    input: CollabRoomSyncRequest,
  ): Promise<SyncOfflineRoomStateResult> {
    await this.__unsafe_ensureInitialized();
    const reserveWrite = this.taskRoomWriteReservation();
    const sync = () => syncOfflineRoomState({ ...this.rpcHost(), reserveWrite }, accountId, input);
    return reserveWrite ? this.taskWrites.enqueue(sync) : sync();
  }

  protected rpcHost(): DocumentEditHost & OfflineSyncRoomHost {
    return {
      document: this.document,
      getDocument: () => this.document,
      collabStorage: this.collabStorage,
      isPurged: () => this.purged,
      resolveIdentity: () => this.resolveIdentity(),
      admitMember: (identity: CollabRoomIdentity, accountId: string) =>
        this.admitMember(identity, accountId),
      registerRoomWithWorkspace: (identity: CollabRoomIdentity, gen?: number) =>
        this.registerRoomWithWorkspace(identity, gen),
      currentGeneration: () => this.roomGeneration,
      closePendingRevision: (now) => this.snapshots.closePendingRevision(now),
      maxStateBytes: () => this.maxStateBytes(),
      now: () => this.now(),
      scheduleAlarm: (now: number) => this.snapshots.scheduleAlarmForPendingWork(now),
    };
  }

  async changeTaskDescriptionConversion(
    accountId: string,
    request: DescriptionConversionRequest,
  ): Promise<DescriptionConversionResponse> {
    await this.__unsafe_ensureInitialized();
    const identity = this.resolveIdentity();
    if (identity?.entityType !== "task" || this.purged) {
      return { kind: "rejected", message: "Task description not found." };
    }
    return this.taskWrites.enqueue(() =>
      changeDescriptionConversion(this.descriptionConversionHost(identity), accountId, request),
    );
  }

  private descriptionConversionHost(identity: CollabRoomIdentity) {
    return {
      storage: this.collabStorage,
      document: this.document,
      now: () => this.now(),
      maxStateBytes: () => this.maxStateBytes(),
      admit: (accountId: string) => this.admitMember(identity, accountId),
      isPurged: () => this.purged,
      reserveReplacement: (accountId: string, operationId: string) =>
        this.reserveDescriptionConversionWrite(identity, accountId, operationId),
      readBatch: (operationId: string) =>
        this.readDescriptionConversionBatch(identity, operationId),
      undoBatch: (input: { readonly actorId: string; readonly operationId: string }) =>
        this.undoDescriptionConversionBatch(identity, input),
      scheduleRecovery: async () => {
        const alarm = await this.ctx.storage.getAlarm();
        const retryAt = this.now() + 5_000;
        if (alarm === null || alarm > retryAt) await this.ctx.storage.setAlarm(retryAt);
      },
      scheduleSnapshot: (now: number) => this.snapshots.scheduleAlarmForPendingWork(now),
    };
  }
}

export type { SyncOfflineRoomStateResult } from "./room-offline-sync.ts";
export type {
  CollabAdmissionResult,
  CollabBodySettledPayload,
  CollabMemberRole,
  CollabRoomIdentity,
  RestoreCollabRevisionResult,
} from "./room-support.ts";
