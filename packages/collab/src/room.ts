import { openDurableObjectSqliteStore } from "@sigo/sqlite-store";
import type { Connection, ConnectionContext, WSMessage } from "partyserver";
import type { CallbackOptions } from "y-partyserver";

import { readDocumentEdit, saveDocumentEdit, type DocumentEditHost } from "./room-document-edit.ts";
import { CollabRoomHooks } from "./room-hooks.ts";
import { handleRoomMessage } from "./room-message.ts";
import { restoreCollabRevision } from "./room-revisions.ts";
import { RoomSnapshots } from "./room-snapshots.ts";
import {
  COLLAB_HANDOFF_HEADER,
  adaptStorage,
  hasSubprotocol,
  readConnectionState,
  type CollabConnectionState,
  type CollabMemberRole,
  type CollabRoomIdentity,
  type RestoreCollabRevisionResult,
} from "./room-support.ts";
import {
  COLLAB_ROOM_PROTOCOL,
  COLLAB_SCHEMA_VERSION,
  COLLAB_SNAPSHOT_DEBOUNCE_MS,
  parseCollabRoomId,
  parseCollabRoomObjectName,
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
  private purged = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.roomEnv = env;
    this.collabStorage = new CollabRoomStorage(
      openDurableObjectSqliteStore(adaptStorage(ctx.storage)),
    );
    this.snapshots = new RoomSnapshots({
      document: this.document,
      collabStorage: this.collabStorage,
      isPurged: () => this.purged,
      resolveIdentity: () => this.resolveIdentity(),
      now: () => this.now(),
      snapshotDebounceMs: () => this.snapshotDebounceMs(),
      revisionIdleMs: () => this.revisionIdleMs(),
      writeMarkdownSnapshot: (identity, markdown, settled) =>
        this.writeMarkdownSnapshot(identity, markdown, settled),
      recordRevision: (identity, input) => this.recordRevision(identity, input),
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
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response(null, { status: 426 });
    }

    const identity = this.resolveIdentity();
    if (!identity) {
      return new Response(null, { status: 404 });
    }

    const accountId = await this.authenticateRequest(request);
    if (!accountId) {
      return new Response(null, { status: 401 });
    }

    const admission = await this.admitMember(identity, accountId);
    if (!admission.allowed) {
      return new Response(null, { status: 404 });
    }

    await this.registerRoomWithWorkspace(identity);

    if (this.pendingSeedMarkdown === undefined) {
      this.pendingSeedMarkdown = admission.seedMarkdown;
    }
    if (this.pendingSeedTitle === undefined) {
      this.pendingSeedTitle = admission.seedTitle ?? null;
    }

    const requestUrl = new URL(request.url);
    const rawClientSessionId = requestUrl.searchParams.get("client")?.trim();
    const clientSessionId =
      rawClientSessionId && rawClientSessionId.length <= 128 ? rawClientSessionId : undefined;

    const handoffId = crypto.randomUUID();
    const displayName = admission.displayName?.trim() || null;
    this.pendingHandoffs.set(handoffId, {
      accountId,
      role: admission.role,
      ...(displayName !== null && { displayName }),
      ...(clientSessionId !== undefined && { clientSessionId }),
    });
    const headers = new Headers(request.headers);
    headers.set(COLLAB_HANDOFF_HEADER, handoffId);

    try {
      const response = await super.fetch(new Request(request, { headers }));
      if (response.status === 101 && response.webSocket) {
        await this.setRoomOpenState(identity, true);
        if (hasSubprotocol(request, COLLAB_ROOM_PROTOCOL)) {
          return new Response(null, {
            status: 101,
            webSocket: response.webSocket,
            headers: { "Sec-WebSocket-Protocol": COLLAB_ROOM_PROTOCOL },
          });
        }
      }
      return response;
    } finally {
      this.pendingHandoffs.delete(handoffId);
    }
  }

  override async onLoad(): Promise<void> {
    this.purged = false;
    this.collabStorage.ensureMigrated(() => this.now());
    const loaded = this.collabStorage.loadIntoDoc(this.document);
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
    const handoffId = ctx.request.headers.get(COLLAB_HANDOFF_HEADER);
    const handoff = handoffId ? this.pendingHandoffs.get(handoffId) : undefined;
    if (handoffId) this.pendingHandoffs.delete(handoffId);
    if (!handoff) {
      connection.close(1008, "unauthorized");
      return;
    }
    connection.setState((prev: unknown) => ({
      ...(typeof prev === "object" && prev !== null ? prev : {}),
      accountId: handoff.accountId,
      role: handoff.role,
      ...(handoff.displayName !== undefined && { displayName: handoff.displayName }),
      ...(handoff.clientSessionId !== undefined && { clientSessionId: handoff.clientSessionId }),
    }));
    // Close any stale half-open socket left behind when the same client session reconnected after a network drop.
    if (handoff.clientSessionId !== undefined) {
      for (const existing of this.getConnections()) {
        if (existing.id === connection.id) continue;
        const existingState = readConnectionState(existing);
        if (
          existingState &&
          existingState.accountId === handoff.accountId &&
          existingState.clientSessionId === handoff.clientSessionId
        ) {
          try {
            existing.close(1000, "reconnected");
          } catch {
            // Ignore close errors on already-closing sockets.
          }
        }
      }
    }
    void super.onConnect(connection, ctx);
  }

  override isReadOnly(connection: Connection): boolean {
    const state = readConnectionState(connection);
    if (!state) return true;
    return state.role === "guest";
  }

  override handleMessage(connection: Connection, message: WSMessage): void {
    handleRoomMessage(
      {
        document: this.document,
        collabStorage: this.collabStorage,
        isReadOnly: (conn) => this.isReadOnly(conn),
        sendWireMessage: (conn, wire) => this.sendWireMessage(conn, wire),
        maxStateBytes: () => this.maxStateBytes(),
        now: () => this.now(),
        scheduleAlarm: (now) => this.scheduleAlarmForPendingWork(now),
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
    await this.flushIfRoomEmpty(connection.id);
  }

  override async onAlarm(): Promise<void> {
    if (this.purged) return;
    await this.snapshots.alarm();
  }

  private scheduleAlarmForPendingWork(now: number): Promise<void> {
    return this.snapshots.scheduleAlarmForPendingWork(now);
  }

  private flushMarkdownSnapshotIfDirty(now: number): Promise<void> {
    return this.snapshots.flushIfDirty(now);
  }

  private closePendingRevision(now: number): Promise<boolean> {
    return this.snapshots.closePendingRevision(now);
  }

  private flushIfRoomEmpty(closingConnectionId?: string): Promise<void> {
    return this.snapshots.flushIfRoomEmpty(closingConnectionId);
  }

  /** Closes every open socket belonging to `accountId` (invoked by `WorkspaceStore` on member removal). */
  async disconnectMember(accountId: string, reason: string): Promise<number> {
    await this.__unsafe_ensureInitialized();
    let closed = 0;
    for (const conn of this.getConnections()) {
      const state = readConnectionState(conn);
      if (!state || state.accountId !== accountId) continue;
      try {
        conn.close(4403, reason);
        closed += 1;
      } catch {
        // Ignore close errors on sockets already closing.
      }
    }
    if (closed > 0) {
      await this.flushIfRoomEmpty();
    }
    return closed;
  }

  /** Updates the live role on every open socket belonging to `accountId` (switches read/write immediately). */
  async updateMemberRole(accountId: string, nextRole: CollabMemberRole): Promise<number> {
    await this.__unsafe_ensureInitialized();
    let updated = 0;
    for (const conn of this.getConnections()) {
      const state = readConnectionState(conn);
      if (!state || state.accountId !== accountId) continue;
      conn.setState((prev: unknown) => ({
        ...(typeof prev === "object" && prev !== null ? prev : {}),
        accountId,
        role: nextRole,
      }));
      this.sendWireMessage(conn, {
        type: "role_changed",
        readOnly: nextRole === "guest",
      });
      updated += 1;
    }
    return updated;
  }

  /** Closes every open socket in this room while preserving persisted Yjs state (soft-delete). */
  async closeAllConnections(reason: string): Promise<number> {
    await this.__unsafe_ensureInitialized();
    let closed = 0;
    for (const conn of this.getConnections()) {
      try {
        conn.close(4404, reason);
        closed += 1;
      } catch {
        // Ignore close errors on sockets already closing.
      }
    }
    if (closed > 0) {
      const now = this.now();
      this.collabStorage.compact(this.document, now);
      await this.flushMarkdownSnapshotIfDirty(now);
      await this.closePendingRevision(now);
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
    for (const conn of this.getConnections()) {
      try {
        conn.close(4404, "room_purged");
      } catch {
        // Ignore close errors on sockets already closing.
      }
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.collabStorage.resetMigrationFlag();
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
        flushMarkdownSnapshotIfDirty: (now) => this.flushMarkdownSnapshotIfDirty(now),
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
      scheduleAlarm: (now) => this.scheduleAlarmForPendingWork(now),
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
