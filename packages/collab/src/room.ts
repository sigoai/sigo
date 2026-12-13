import { openDurableObjectSqliteStore, type DurableObjectSqliteStorage } from "@sigo/sqlite-store";
import { fromBase64UrlEncoded, toBase64UrlEncoded } from "lib0/buffer";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type { Connection, ConnectionContext, WSMessage } from "partyserver";
import { YServer, type CallbackOptions } from "y-partyserver";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { z } from "zod";

import { buildDocumentBlockUpdate, documentEditorMarkdown } from "./document-edit.ts";
import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_REVISION_IDLE_MS,
  COLLAB_ROOM_PROTOCOL,
  COLLAB_SNAPSHOT_DEBOUNCE_MS,
  parseCollabRoomId,
  parseCollabRoomObjectName,
  saveDocumentEditInputSchema,
  type SaveDocumentEditInput,
  type SaveDocumentEditResult,
  type CollabBodyKind,
  type CollabEntityType,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
  type CollabWireMessage,
} from "./schema.ts";
import {
  CollabRoomStorage,
  buildReplaceDocumentUpdate,
  checkMergedUpdateSize,
  yDocToMarkdown,
} from "./server.ts";

// Durable Object base class for `CollabRoom` built on `y-partyserver` with WebSocket hibernation,
// write-before-broadcast SQLite durability, 512 KB cap enforcement, self-admission, one-time markdown seeding,
// debounced markdown snapshot back-write, and 5-minute/empty Description revision closing (ADR-0060).

const MESSAGE_SYNC = 0;
const WS_READY_STATE_CONNECTING = 0;
const WS_READY_STATE_OPEN = 1;
const COLLAB_HANDOFF_HEADER = "x-sigo-collab-handoff";

function documentEditScope(
  identity: CollabRoomIdentity,
  accountId: string,
  state: string,
): Uint8Array<ArrayBuffer> {
  return new Uint8Array(
    new TextEncoder().encode(
      JSON.stringify([identity.workspaceId, identity.roomId, accountId, state]),
    ),
  );
}

export type CollabMemberRole = "owner" | "member" | "guest";

export type CollabAdmissionResult =
  | {
      readonly allowed: true;
      readonly role: CollabMemberRole;
      readonly displayName?: string | null | undefined;
      readonly seedMarkdown: string | null;
    }
  | {
      readonly allowed: false;
      readonly reason: string;
    };

export interface CollabRoomIdentity {
  readonly workspaceId: string;
  readonly roomId: string;
  readonly entityType: CollabEntityType;
  readonly bodyKind: CollabBodyKind;
  readonly entityId: string;
}

export type RestoreCollabRevisionResult =
  | {
      readonly ok: true;
      readonly revision: CollabRevisionSummary;
      readonly markdown: string;
    }
  | {
      readonly ok: false;
      readonly code: "not_found" | "size_limit_exceeded" | "invalid_room";
      readonly message: string;
    };

const collabConnectionStateSchema = z.object({
  accountId: z.string().min(1),
  role: z.enum(["owner", "member", "guest"]),
  displayName: z.string().min(1).nullable().optional(),
  clientSessionId: z.string().min(1).optional(),
});

type CollabConnectionState = z.infer<typeof collabConnectionStateSchema>;

function adaptStorage(storage: DurableObjectStorage): DurableObjectSqliteStorage {
  return {
    sql: {
      exec(query, ...bindings) {
        return storage.sql.exec(query, ...bindings);
      },
    },
    transactionSync<T>(closure: () => T): T {
      return storage.transactionSync(closure);
    },
  };
}

function readConnectionState(connection: Connection): CollabConnectionState | null {
  const parsed = collabConnectionStateSchema.safeParse(connection.state);
  return parsed.success ? parsed.data : null;
}

function hasSubprotocol(request: Request, protocol: string): boolean {
  const header = request.headers.get("Sec-WebSocket-Protocol");
  if (!header) return false;
  return header
    .split(",")
    .map((entry) => entry.trim())
    .includes(protocol);
}

function toUint8Array(message: Exclude<WSMessage, string>): Uint8Array {
  if (message instanceof Uint8Array) return message;
  if (message instanceof ArrayBuffer) return new Uint8Array(message);
  return new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
}

function sendFrame(connection: Connection, payload: Uint8Array): void {
  if (
    connection.readyState !== undefined &&
    connection.readyState !== WS_READY_STATE_CONNECTING &&
    connection.readyState !== WS_READY_STATE_OPEN
  ) {
    return;
  }
  try {
    connection.send(payload);
  } catch {
    // Ignore transient send errors on sockets tearing down concurrently.
  }
}

export abstract class BaseCollabRoom<Env extends Cloudflare.Env = Cloudflare.Env> extends YServer {
  static override options: { hibernate?: boolean } = { hibernate: true };
  static override callbackOptions: CallbackOptions = {
    debounceWait: COLLAB_SNAPSHOT_DEBOUNCE_MS,
    debounceMaxWait: 10_000,
  };

  protected readonly roomEnv: Env;
  private readonly collabStorage: CollabRoomStorage;
  private readonly pendingHandoffs = new Map<string, CollabConnectionState>();
  private pendingSeedMarkdown: string | null | undefined = undefined;
  private purged = false;
  private snapshotFlush: Promise<void> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.roomEnv = env;
    this.collabStorage = new CollabRoomStorage(
      openDurableObjectSqliteStore(adaptStorage(ctx.storage)),
    );
  }

  /** Verifies the Account session (Bearer token or Desktop Account JWT) on connect. */
  protected abstract authenticateRequest(request: Request): Promise<string | null>;

  /** Queries `WorkspaceStore` for member role and entity/body admission + optional markdown seed. */
  protected abstract admitMember(
    identity: CollabRoomIdentity,
    accountId: string,
  ): Promise<CollabAdmissionResult>;

  /** Queries `WorkspaceStore` for optional markdown seed when waking cold without an HTTP admission. */
  protected abstract getSeedMarkdown(identity: CollabRoomIdentity): Promise<string | null>;

  /** Records this room in `WorkspaceStore`'s `ws_rooms` registry. */
  protected abstract registerRoomWithWorkspace(identity: CollabRoomIdentity): Promise<void>;

  /** Updates this room's open/closed connection state in `WorkspaceStore`'s `ws_rooms` registry (ADR-0060). */
  protected abstract setRoomOpenState(identity: CollabRoomIdentity, open: boolean): Promise<void>;

  /** Writes the derived markdown snapshot back to `WorkspaceStore`. */
  protected abstract writeMarkdownSnapshot(
    identity: CollabRoomIdentity,
    markdown: string,
  ): Promise<void>;

  /** Appends a closed Description revision to `WorkspaceStore` (+ R2 when oversized). */
  protected abstract recordRevision(
    identity: CollabRoomIdentity,
    input: {
      readonly markdown: string;
      readonly editorAccountIds: readonly string[];
      readonly editorNames?: Readonly<Record<string, string>> | undefined;
    },
  ): Promise<CollabRevisionSummary>;

  /** Reads a historical Description revision (including R2 overflow) for restore. */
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
      this.pendingSeedMarkdown = null;
      return;
    }

    const identity = this.resolveIdentity();
    if (!identity) return;

    const seedMarkdown =
      this.pendingSeedMarkdown !== undefined
        ? this.pendingSeedMarkdown
        : await this.getSeedMarkdown(identity);
    this.pendingSeedMarkdown = null;

    if (seedMarkdown !== null && seedMarkdown.trim().length > 0) {
      this.collabStorage.seedOnceFromMarkdown(
        this.document,
        seedMarkdown,
        this.now(),
        null,
        undefined,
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
    if (typeof message === "string") {
      super.handleMessage(connection, message);
      return;
    }

    const bytes = toUint8Array(message);
    const peekDecoder = decoding.createDecoder(bytes);
    const outerType = decoding.readVarUint(peekDecoder);
    if (outerType !== MESSAGE_SYNC) {
      super.handleMessage(connection, message);
      return;
    }

    const syncType = decoding.readVarUint(peekDecoder);
    if (syncType === syncProtocol.messageYjsSyncStep1) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MESSAGE_SYNC);
      syncProtocol.readSyncStep1(peekDecoder, encoder, this.document);
      if (encoding.length(encoder) > 1) {
        sendFrame(connection, encoding.toUint8Array(encoder));
      }
      return;
    }

    if (
      syncType !== syncProtocol.messageYjsSyncStep2 &&
      syncType !== syncProtocol.messageYjsUpdate
    ) {
      return;
    }

    if (this.isReadOnly(connection)) {
      this.sendWireMessage(connection, {
        type: "error",
        code: "read_only",
        message: "Guests have read-only access.",
      });
      return;
    }

    const update = decoding.readVarUint8Array(peekDecoder);
    if (update.byteLength === 0) return;

    const maxBytes = this.maxStateBytes();
    const sizeCheck = checkMergedUpdateSize(this.document, update, maxBytes);
    if (!sizeCheck.allowed) {
      this.sendWireMessage(connection, {
        type: "error",
        code: "size_limit_exceeded",
        message: `Description exceeds the ${String(Math.floor(maxBytes / 1024))} KB limit.`,
        maxBytes,
        actualBytes: sizeCheck.mergedBytes,
      });
      return;
    }

    const state = readConnectionState(connection);
    const now = this.now();

    // Persist to SQLite update log BEFORE applying/broadcasting (ADR-0060).
    this.collabStorage.appendUpdate({
      update,
      actorAccountId: state?.accountId ?? null,
      actorName: state?.displayName ?? null,
      now,
    });
    void this.scheduleAlarmForPendingWork(now);

    // Applying to `this.document` triggers `YServer`'s broadcast and debounced `onSave()`.
    Y.applyUpdate(this.document, update, connection);
  }

  override async onSave(): Promise<void> {
    if (this.purged) return;
    const now = this.now();
    this.collabStorage.compact(this.document, now);
    await this.flushMarkdownSnapshotIfDirty(now);
    await this.scheduleAlarmForPendingWork(now);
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
    const now = this.now();
    const pending = this.collabStorage.readPendingState();

    if (pending.snapshotDirty) {
      this.collabStorage.compact(this.document, now);
      await this.flushMarkdownSnapshotIfDirty(now);
    }

    const refreshed = this.collabStorage.readPendingState();
    if (refreshed.dirty && refreshed.lastEditAt !== null) {
      if (now >= refreshed.lastEditAt + this.revisionIdleMs()) {
        await this.closePendingRevision(now);
      } else {
        await this.ctx.storage.setAlarm(refreshed.lastEditAt + this.revisionIdleMs());
      }
    }
  }

  private async scheduleAlarmForPendingWork(now: number): Promise<void> {
    if (this.purged) return;
    const pending = this.collabStorage.readPendingState();
    if (pending.snapshotDirty) {
      const target = now + this.snapshotDebounceMs();
      const existing = await this.ctx.storage.getAlarm();
      if (existing === null || existing > target) {
        await this.ctx.storage.setAlarm(target);
      }
      return;
    }
    if (pending.dirty && pending.lastEditAt !== null) {
      await this.ctx.storage.setAlarm(pending.lastEditAt + this.revisionIdleMs());
    }
  }

  private flushMarkdownSnapshotIfDirty(now: number): Promise<void> {
    this.snapshotFlush ??= this.writePendingMarkdownSnapshots(now).finally(() => {
      this.snapshotFlush = undefined;
    });
    return this.snapshotFlush;
  }

  private async writePendingMarkdownSnapshots(now: number): Promise<void> {
    const identity = this.resolveIdentity();
    if (!identity) return;
    const readMarkdown =
      identity.entityType === "document"
        ? () => documentEditorMarkdown(this.document)
        : () => yDocToMarkdown(this.document);

    while (!this.purged && this.collabStorage.readPendingState().snapshotDirty) {
      const markdown = readMarkdown();
      await this.writeMarkdownSnapshot(identity, markdown);
      // Updates can arrive while the WorkspaceStore write is in flight.
      if (!this.purged && markdown === readMarkdown()) {
        this.collabStorage.markSnapshotFlushed(now);
      }
    }
  }

  private async closePendingRevision(now: number): Promise<boolean> {
    const identity = this.resolveIdentity();
    if (!identity) return false;
    await this.flushMarkdownSnapshotIfDirty(now);
    const consumed = this.collabStorage.consumePendingRevision(now);
    if (!consumed) return false;
    const markdown =
      identity.entityType === "document"
        ? documentEditorMarkdown(this.document)
        : yDocToMarkdown(this.document);
    await this.recordRevision(identity, {
      markdown,
      editorAccountIds: consumed.editors,
      editorNames: consumed.editorNames,
    });
    return true;
  }

  private async flushIfRoomEmpty(closingConnectionId?: string): Promise<void> {
    let remainingOpen = 0;
    for (const conn of this.getConnections()) {
      if (closingConnectionId !== undefined && conn.id === closingConnectionId) continue;
      if (conn.readyState === WS_READY_STATE_OPEN) {
        remainingOpen += 1;
      }
    }
    if (remainingOpen > 0) return;

    const now = this.now();
    this.collabStorage.compact(this.document, now);
    await this.flushMarkdownSnapshotIfDirty(now);
    await this.closePendingRevision(now);
    await this.ctx.storage.deleteAlarm();
    const identity = this.resolveIdentity();
    if (identity) {
      await this.setRoomOpenState(identity, false);
    }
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
    const identity = this.resolveIdentity();
    if (!identity) {
      return { ok: false, code: "invalid_room", message: "Invalid collaboration room." };
    }

    const target = await this.readRevision(identity, input.revisionId);
    if (!target) {
      return { ok: false, code: "not_found", message: "Description revision not found." };
    }

    const replacement = buildReplaceDocumentUpdate(this.document, target.markdown);
    if (replacement.mergedBytes > this.maxStateBytes()) {
      return {
        ok: false,
        code: "size_limit_exceeded",
        message: "Restored description exceeds the 512 KB limit.",
      };
    }

    const now = this.now();
    // Write to SQLite log BEFORE applying/broadcasting to connected clients.
    this.collabStorage.appendUpdate({
      update: replacement.update,
      actorAccountId: input.actorAccountId,
      actorName: input.actorName ?? null,
      now,
    });
    Y.applyUpdate(this.document, replacement.update, "collab-restore");

    this.collabStorage.compact(this.document, now);
    const canonicalMarkdown = yDocToMarkdown(this.document);
    await this.flushMarkdownSnapshotIfDirty(now);
    // Clear pending dirty flag and immediately record a new revision entry (preserving all prior revisions).
    this.collabStorage.consumePendingRevision(now);
    const trimmedActorName = input.actorName?.trim();
    const revision = await this.recordRevision(identity, {
      markdown: canonicalMarkdown,
      editorAccountIds: [input.actorAccountId],
      ...(trimmedActorName ? { editorNames: { [input.actorAccountId]: trimmedActorName } } : {}),
    });
    return { ok: true, revision, markdown: canonicalMarkdown };
  }

  private documentEditKey(): Promise<CryptoKey> {
    const raw = fromBase64UrlEncoded(this.collabStorage.documentEditKey());
    return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, [
      "sign",
      "verify",
    ]);
  }

  /** Returns the live detached editor base, including the opaque Yjs block anchors. */
  async readDocumentEdit(accountId: string): Promise<{ base: string; markdown: string } | null> {
    await this.__unsafe_ensureInitialized();
    const identity = this.resolveIdentity();
    if (identity?.entityType !== "document") return null;
    const admission = await this.admitMember(identity, accountId);
    if (!admission.allowed || this.purged) return null;
    await this.registerRoomWithWorkspace(identity);
    const currentAdmission = await this.admitMember(identity, accountId);
    if (!currentAdmission.allowed || this.purged) return null;
    const state = toBase64UrlEncoded(Y.encodeStateAsUpdate(this.document));
    const markdown = documentEditorMarkdown(this.document);
    const signature = await crypto.subtle.sign(
      "HMAC",
      await this.documentEditKey(),
      documentEditScope(identity, accountId, state),
    );
    return { base: `${state}.${toBase64UrlEncoded(new Uint8Array(signature))}`, markdown };
  }

  /** Checks and applies the detached edit without yielding between live comparison and append. */
  async saveDocumentEdit(
    accountId: string,
    input: SaveDocumentEditInput,
  ): Promise<SaveDocumentEditResult> {
    const parsed = saveDocumentEditInputSchema.safeParse(input);
    const invalid = {
      kind: "error",
      code: "invalid_edit",
      message: "Invalid or overly large Document edit.",
    } as const;
    if (!parsed.success) return invalid;
    await this.__unsafe_ensureInitialized();
    const identity = this.resolveIdentity();
    const missing = {
      kind: "error",
      code: "not_found",
      message: "Document room not found.",
    } as const;
    if (identity?.entityType !== "document") return missing;
    const admitted = await this.admitMember(identity, accountId);
    if (!admitted.allowed || this.purged) return missing;
    if (admitted.role === "guest")
      return { kind: "error", code: "read_only", message: "Guests have read-only access." };
    await this.registerRoomWithWorkspace(identity);
    const [state, signature] = parsed.data.base.split(".");
    if (
      !state ||
      !signature ||
      !(await crypto.subtle.verify(
        "HMAC",
        await this.documentEditKey(),
        fromBase64UrlEncoded(signature),
        documentEditScope(identity, accountId, state),
      ))
    )
      return invalid;
    const admission = await this.admitMember(identity, accountId);
    if (!admission.allowed || this.purged) return missing;
    if (admission.role === "guest") {
      return { kind: "error", code: "read_only", message: "Guests have read-only access." };
    }

    let result: ReturnType<typeof buildDocumentBlockUpdate>;
    try {
      const base = fromBase64UrlEncoded(state);
      if (base.byteLength > this.maxStateBytes()) return invalid;
      result = buildDocumentBlockUpdate(
        this.document,
        base,
        parsed.data.markdown,
        parsed.data.decisions,
      );
    } catch {
      return invalid;
    }
    if (result.kind === "conflict") return result;
    if (result.kind === "updated") {
      if (result.mergedBytes > this.maxStateBytes()) {
        return {
          kind: "error",
          code: "size_limit_exceeded",
          message: "Document exceeds the collaboration size limit.",
        };
      }
      const now = this.now();
      this.collabStorage.appendUpdate({ update: result.update, actorAccountId: accountId, now });
      Y.applyUpdate(this.document, result.update, "document-editor");
      void this.scheduleAlarmForPendingWork(now);
    }
    return { kind: "saved", markdown: documentEditorMarkdown(this.document) };
  }

  /** Reports whether this room currently has persisted Yjs state in SQLite. */
  async hasPersistedState(): Promise<boolean> {
    if (this.purged) return false;
    return this.collabStorage.hasPersistedData();
  }
}
