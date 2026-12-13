import {
  runNamespaceMigrations,
  type NamespaceMigrationSet,
  type SqliteExecutor,
  type SqliteStore,
} from "@sigo/sqlite-store";
import { z } from "zod";

import type { WorkspaceRosterSnapshot } from "../application/workspace-store-port.ts";
import {
  WORKSPACE_RESTORE_WINDOW_MS,
  workspaceRoleSchema,
  type WorkspaceRole,
} from "../contract.ts";
import {
  WORKSPACE_CHANGE_LOG_RETENTION_MS,
  WORKSPACE_MUTATION_RETENTION_MS,
  workspaceChangeOpSchema,
  workspaceChangeRecordSchema,
  type WorkspaceChangeOp,
  type WorkspaceChangeRecord,
  type WorkspaceMutateOutput,
  type WorkspacePullOutput,
  type WorkspaceSnapshotCollection,
  type WorkspaceSyncErrorCode,
} from "../sync-contract.ts";

// Generic per-Workspace Durable Object SQLite kernel (ADR-0059).
// Owns migrations, member roster, monotonic counters, change log (`seq`), `mutationId` idempotency,
// room registry, alarm scheduling, and post-commit lifecycle hooks. Contains zero Task- or Collab-specific logic.

const KERNEL_PURGE_ALARM_OWNER = "kernel:workspace_purge";
const KERNEL_RETENTION_ALARM_OWNER = "kernel:retention_cleanup";
const ENTITY_PURGE_ALARM_PREFIX = "kernel:entity_purge:";
const ENTITY_PURGE_RETRY_MS = 60_000;
const entityPurgeTargetSchema = z.tuple([z.string(), z.string()]);

function entityPurgeAlarmOwner(
  event: Pick<WorkspaceEntityLifecycleEvent, "entityType" | "entityId">,
): string {
  return ENTITY_PURGE_ALARM_PREFIX + JSON.stringify([event.entityType, event.entityId]);
}

export const WORKSPACE_STORE_KERNEL_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "workspace-store",
  prefix: "ws_",
  migrations: [
    {
      version: 1,
      name: "create_workspace_store_kernel",
      sql: `
        CREATE TABLE ws_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE ws_roster (
          account_id TEXT PRIMARY KEY,
          role TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE ws_counters (
          name TEXT PRIMARY KEY,
          value INTEGER NOT NULL
        );

        CREATE TABLE ws_changes (
          seq INTEGER PRIMARY KEY,
          collection TEXT NOT NULL,
          op TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          payload TEXT,
          actor_account_id TEXT,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX ws_changes_created_at_idx ON ws_changes (created_at);

        CREATE TABLE ws_mutations (
          mutation_id TEXT PRIMARY KEY,
          mutation_type TEXT NOT NULL,
          actor_account_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          result_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX ws_mutations_created_at_idx ON ws_mutations (created_at);

        CREATE TABLE ws_rooms (
          room_id TEXT PRIMARY KEY,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX ws_rooms_entity_idx ON ws_rooms (entity_type, entity_id);

        CREATE TABLE ws_alarms (
          owner TEXT PRIMARY KEY,
          scheduled_at INTEGER NOT NULL
        );
      `,
    },
    {
      version: 2,
      name: "add_ws_roster_display_name",
      sql: `
        ALTER TABLE ws_roster ADD COLUMN display_name TEXT;
      `,
    },
    {
      version: 3,
      name: "add_mutation_changes_json",
      sql: `
        ALTER TABLE ws_mutations ADD COLUMN changes_json TEXT NOT NULL DEFAULT '[]';
      `,
    },
    {
      version: 4,
      name: "add_ws_rooms_is_open",
      sql: `
        ALTER TABLE ws_rooms ADD COLUMN is_open INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX ws_rooms_open_idx ON ws_rooms (is_open);
      `,
    },
  ],
};

export class WorkspaceStoreError extends Error {
  readonly code: WorkspaceSyncErrorCode;
  readonly data?: unknown;

  constructor(code: WorkspaceSyncErrorCode, message: string, data?: unknown) {
    super(message);
    this.name = "WorkspaceStoreError";
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

export interface WorkspaceChangeInput {
  readonly collection: string;
  readonly op: WorkspaceChangeOp;
  readonly entityId: string;
  readonly payload: unknown;
}

export interface WorkspaceEntityLifecycleEvent {
  readonly kind: "entity_deleted" | "entity_restored" | "entity_purged";
  readonly workspaceId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly actorAccountId: string | null;
  readonly now: number;
}

export interface WorkspaceRoomRecord {
  readonly roomId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly isOpen: boolean;
  readonly createdAt: number;
}

export interface WorkspaceRoomRegistry {
  register(input: {
    readonly roomId: string;
    readonly entityType: string;
    readonly entityId: string;
    readonly isOpen?: boolean | undefined;
  }): void;
  setOpen(roomId: string, open: boolean): void;
  unregister(roomId: string): void;
  list(filter?: {
    readonly entityType?: string;
    readonly entityId?: string;
    readonly openOnly?: boolean;
  }): WorkspaceRoomRecord[];
}

export interface WorkspaceAlarmScheduler {
  setAlarm(atMs: number): Promise<void>;
  deleteAlarm(): Promise<void>;
  getAlarm(): Promise<number | null>;
}

export interface WorkspaceRosterMemberInfo {
  readonly accountId: string;
  readonly role: WorkspaceRole;
  readonly name: string | null;
}

export interface WorkspaceMutationContext {
  readonly workspaceId: string;
  readonly workspaceKey: string;
  readonly actorAccountId: string;
  readonly actorRole: WorkspaceRole;
  readonly actorName: string | null;
  readonly mutationId: string;
  readonly now: number;
  readonly tx: SqliteExecutor;
  /** Checks whether the identifier still has post-commit purge work pending. */
  hasPendingEntityPurge(entityType: string, entityId: string): boolean;
  /** Reads an active Workspace member from the mirrored roster inside the current transaction. */
  getMember(accountId: string): WorkspaceRosterMemberInfo | null;
  /** Allocates the next monotonic integer for `name` inside the current transaction (never reused). */
  nextCounter(name: string): number;
  /** Appends a change log row, bumps `seq`, and queues it for post-commit broadcast. */
  emitChange(change: WorkspaceChangeInput): WorkspaceChangeRecord;
  /** Queues an entity lifecycle hook to fire after the current SQLite transaction commits. */
  emitLifecycleEvent(event: WorkspaceEntityLifecycleEvent): void;
  /** Schedules a named alarm persisted in `ws_alarms` (synced with DO alarm after commit). */
  scheduleAlarm(owner: string, atMs: number): void;
  /** Cancels a named alarm persisted in `ws_alarms`. */
  cancelAlarm(owner: string): void;
}

export type WorkspaceMutationHandler = (ctx: WorkspaceMutationContext, payload: unknown) => unknown;

export interface WorkspaceQueryContext {
  readonly workspaceId: string;
  readonly workspaceKey: string;
  readonly actorAccountId: string;
  readonly actorRole: WorkspaceRole;
  readonly now: number;
  readonly store: SqliteStore;
}

export type WorkspaceQueryHandler = (ctx: WorkspaceQueryContext, payload: unknown) => unknown;

export interface WorkspaceSystemTxContext {
  readonly workspaceId: string;
  readonly workspaceKey: string;
  readonly now: number;
  readonly tx: SqliteExecutor;
  nextCounter(name: string): number;
  /** Clears Project associations through the owning modules inside this transaction. */
  clearProjectReferences(projectId: string): void;
  emitChange(change: WorkspaceChangeInput): WorkspaceChangeRecord;
  emitLifecycleEvent(event: WorkspaceEntityLifecycleEvent): void;
  scheduleAlarm(owner: string, atMs: number): void;
  cancelAlarm(owner: string): void;
}

export interface WorkspaceHookContext {
  readonly workspaceId: string;
  readonly workspaceKey: string;
  readonly now: number;
  readonly store: SqliteStore;
  readonly rooms: WorkspaceRoomRegistry;
  /** Runs an atomic system write (for example clearing Task owner on member removal) and broadcasts emitted changes. */
  runSystemTransaction<T>(fn: (ctx: WorkspaceSystemTxContext) => T): Promise<T>;
  scheduleAlarm(owner: string, atMs: number): Promise<void>;
  cancelAlarm(owner: string): Promise<void>;
}

export interface WorkspaceLifecycleHooks {
  onWorkspaceInitialized?(ctx: WorkspaceHookContext): void | Promise<void>;
  onMemberJoined?(
    ctx: WorkspaceHookContext,
    event: { readonly accountId: string; readonly role: WorkspaceRole },
  ): void | Promise<void>;
  onMemberRemoved?(
    ctx: WorkspaceHookContext,
    event: {
      readonly accountId: string;
      readonly previousRole: WorkspaceRole;
      readonly previousName: string | null;
    },
  ): void | Promise<void>;
  onMemberRoleChanged?(
    ctx: WorkspaceHookContext,
    event: {
      readonly accountId: string;
      readonly previousRole: WorkspaceRole;
      readonly nextRole: WorkspaceRole;
      readonly previousName: string | null;
    },
  ): void | Promise<void>;
  onEntityDeleted?(
    ctx: WorkspaceHookContext,
    event: {
      readonly entityType: string;
      readonly entityId: string;
      readonly actorAccountId: string | null;
    },
  ): void | Promise<void>;
  onEntityRestored?(
    ctx: WorkspaceHookContext,
    event: {
      readonly entityType: string;
      readonly entityId: string;
      readonly actorAccountId: string | null;
    },
  ): void | Promise<void>;
  onEntityPurged?(
    ctx: WorkspaceHookContext,
    event: { readonly entityType: string; readonly entityId: string },
  ): void | Promise<void>;
  onWorkspaceDeleted?(
    ctx: WorkspaceHookContext,
    event: { readonly deletedAt: number },
  ): void | Promise<void>;
  onWorkspaceRestored?(ctx: WorkspaceHookContext): void | Promise<void>;
  onWorkspacePurged?(ctx: WorkspaceHookContext): void | Promise<void>;
}

export interface WorkspaceEntityBodyState {
  readonly exists: boolean;
  readonly deleted: boolean;
  /**
   * Non-null only when the entity's body originated as markdown (Bot, API, import).
   * Client-created entities return `null` so `CollabRoom` never seeds from markdown.
   */
  readonly seedMarkdown: string | null;
}

export interface WorkspaceEntityBodyAdapter {
  readonly entityType: string;
  getBodyState(tx: SqliteExecutor, entityId: string, bodyKind: string): WorkspaceEntityBodyState;
  applyBodyMarkdownSnapshot(
    ctx: WorkspaceSystemTxContext,
    input: {
      readonly entityId: string;
      readonly bodyKind: string;
      readonly markdown: string;
    },
  ): void;
}

export interface WorkspaceContentModule {
  readonly name: string;
  readonly migrations?: NamespaceMigrationSet | undefined;
  readonly mutations?: Readonly<Record<string, WorkspaceMutationHandler>> | undefined;
  readonly readSnapshot?:
    | ((tx: SqliteExecutor, workspaceKey: string) => readonly WorkspaceSnapshotCollection[])
    | undefined;
  readonly queries?: Readonly<Record<string, WorkspaceQueryHandler>> | undefined;
  readonly bodyAdapters?: readonly WorkspaceEntityBodyAdapter[] | undefined;
  readonly hooks?: WorkspaceLifecycleHooks | undefined;
  readonly onClearProjectReferences?:
    | ((ctx: WorkspaceSystemTxContext, projectId: string) => void)
    | undefined;
  readonly onAlarm?: ((ctx: WorkspaceHookContext) => void | Promise<void>) | undefined;
}

export interface WorkspaceStoreKernelOptions {
  readonly store: SqliteStore;
  readonly modules?: readonly WorkspaceContentModule[] | undefined;
  readonly now?: (() => number) | undefined;
  readonly alarmScheduler?: WorkspaceAlarmScheduler | undefined;
  readonly changeLogRetentionMs?: number | undefined;
  readonly mutationRetentionMs?: number | undefined;
  readonly onCloseMemberSockets?:
    | ((accountId: string, reason: string) => void | Promise<void>)
    | undefined;
  readonly onCloseAllSockets?: ((reason: string) => void | Promise<void>) | undefined;
  readonly onBroadcastChanges?:
    | ((changes: readonly WorkspaceChangeRecord[], excludeSocketId?: string) => void)
    | undefined;
  readonly onBroadcastRosterUpdated?:
    | ((
        accountId: string,
        event: { readonly workspaceKey: string; readonly role: WorkspaceRole },
      ) => void)
    | undefined;
  readonly onPurgeStorage?: (() => Promise<void>) | undefined;
}

const metaValueRowSchema = z.object({ value: z.string() });
const rosterRowSchema = z.object({
  account_id: z.string(),
  role: workspaceRoleSchema,
  display_name: z.string().nullable().optional(),
});
const counterRowSchema = z.object({ value: z.number().int() });
const mutationRowSchema = z.object({
  seq: z.number().int(),
  result_json: z.string(),
  changes_json: z.string(),
});
const changeRecordListSchema = z.array(workspaceChangeRecordSchema);
const minCreatedAtRowSchema = z.object({ min_created_at: z.number().int().nullable() });
const changeRowSchema = z.object({
  seq: z.number().int().positive(),
  collection: z.string(),
  op: workspaceChangeOpSchema,
  entity_id: z.string(),
  payload: z.string().nullable(),
  actor_account_id: z.string().nullable(),
  created_at: z.number().int(),
});
const roomRowSchema = z.object({
  room_id: z.string(),
  entity_type: z.string(),
  entity_id: z.string(),
  is_open: z.number().int(),
  created_at: z.number().int(),
});
const alarmRowSchema = z.object({
  owner: z.string(),
  scheduled_at: z.number().int(),
});
const minSeqRowSchema = z.object({ min_seq: z.number().int().nullable() });

function readMeta(tx: SqliteExecutor, key: string): string | undefined {
  const raw = tx.get("SELECT value FROM ws_meta WHERE key = ?", key);
  if (!raw) return undefined;
  return metaValueRowSchema.parse(raw).value;
}

function writeMeta(tx: SqliteExecutor, key: string, value: string): void {
  tx.run(
    "INSERT INTO ws_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );
}

function deleteMeta(tx: SqliteExecutor, key: string): void {
  tx.run("DELETE FROM ws_meta WHERE key = ?", key);
}

function readIntMeta(tx: SqliteExecutor, key: string, fallback = 0): number {
  const raw = readMeta(tx, key);
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function nextCounterTx(tx: SqliteExecutor, name: string): number {
  const existing = tx.get("SELECT value FROM ws_counters WHERE name = ?", name);
  const next = existing ? counterRowSchema.parse(existing).value + 1 : 1;
  tx.run(
    "INSERT INTO ws_counters (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
    name,
    next,
  );
  return next;
}

function emitChangeTx(
  tx: SqliteExecutor,
  actorAccountId: string | null,
  now: number,
  change: WorkspaceChangeInput,
): WorkspaceChangeRecord {
  const nextSeq = readIntMeta(tx, "seq", 0) + 1;
  writeMeta(tx, "seq", String(nextSeq));
  const payloadJson =
    change.payload === undefined || change.payload === null ? null : JSON.stringify(change.payload);
  tx.run(
    `INSERT INTO ws_changes (seq, collection, op, entity_id, payload, actor_account_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    nextSeq,
    change.collection,
    change.op,
    change.entityId,
    payloadJson,
    actorAccountId,
    now,
  );
  return {
    seq: nextSeq,
    collection: change.collection,
    op: change.op,
    entityId: change.entityId,
    payload: change.payload ?? null,
    actorAccountId,
    createdAt: now,
  };
}

function setAlarmTx(tx: SqliteExecutor, owner: string, atMs: number): void {
  tx.run(
    "INSERT INTO ws_alarms (owner, scheduled_at) VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET scheduled_at = excluded.scheduled_at",
    owner,
    atMs,
  );
}

function deleteAlarmTx(tx: SqliteExecutor, owner: string): void {
  tx.run("DELETE FROM ws_alarms WHERE owner = ?", owner);
}

function sortSnapshotCollections(
  collections: readonly WorkspaceSnapshotCollection[],
): WorkspaceSnapshotCollection[] {
  const open: WorkspaceSnapshotCollection[] = [];
  const closed: WorkspaceSnapshotCollection[] = [];
  for (const col of collections) {
    if (col.phase === "closed") closed.push(col);
    else open.push(col);
  }
  return [...open, ...closed];
}

function scheduleNextRetentionAlarmTx(
  tx: SqliteExecutor,
  changeLogRetentionMs: number,
  mutationRetentionMs: number,
): void {
  const oldestChangeRow = tx.get("SELECT MIN(created_at) AS min_created_at FROM ws_changes");
  const oldestChange = oldestChangeRow
    ? minCreatedAtRowSchema.parse(oldestChangeRow).min_created_at
    : null;
  const oldestMutationRow = tx.get("SELECT MIN(created_at) AS min_created_at FROM ws_mutations");
  const oldestMutation = oldestMutationRow
    ? minCreatedAtRowSchema.parse(oldestMutationRow).min_created_at
    : null;

  let nextExpiry: number | null = null;
  if (oldestChange !== null) {
    nextExpiry = oldestChange + changeLogRetentionMs;
  }
  if (oldestMutation !== null) {
    const mutationExpiry = oldestMutation + mutationRetentionMs;
    nextExpiry = nextExpiry === null ? mutationExpiry : Math.min(nextExpiry, mutationExpiry);
  }

  if (nextExpiry !== null) {
    setAlarmTx(tx, KERNEL_RETENTION_ALARM_OWNER, nextExpiry);
  } else {
    deleteAlarmTx(tx, KERNEL_RETENTION_ALARM_OWNER);
  }
}

function pruneExpiredRetentionTx(
  tx: SqliteExecutor,
  now: number,
  changeLogRetentionMs: number,
  mutationRetentionMs: number,
): void {
  tx.run("DELETE FROM ws_changes WHERE created_at <= ?", now - changeLogRetentionMs);
  tx.run("DELETE FROM ws_mutations WHERE created_at <= ?", now - mutationRetentionMs);
  scheduleNextRetentionAlarmTx(tx, changeLogRetentionMs, mutationRetentionMs);
}

export class WorkspaceStoreKernel {
  private readonly store: SqliteStore;
  private readonly modules: readonly WorkspaceContentModule[];
  private readonly mutationHandlers: Map<string, WorkspaceMutationHandler>;
  private readonly queryHandlers: Map<string, WorkspaceQueryHandler>;
  private readonly bodyAdapters: Map<string, WorkspaceEntityBodyAdapter>;
  private readonly now: () => number;
  private readonly alarmScheduler: WorkspaceAlarmScheduler | undefined;
  private readonly changeLogRetentionMs: number;
  private readonly mutationRetentionMs: number;
  private readonly onCloseMemberSockets:
    | ((accountId: string, reason: string) => void | Promise<void>)
    | undefined;
  private readonly onCloseAllSockets: ((reason: string) => void | Promise<void>) | undefined;
  private readonly onBroadcastChanges:
    | ((changes: readonly WorkspaceChangeRecord[], excludeSocketId?: string) => void)
    | undefined;
  private readonly onBroadcastRosterUpdated:
    | ((
        accountId: string,
        event: { readonly workspaceKey: string; readonly role: WorkspaceRole },
      ) => void)
    | undefined;
  private readonly onPurgeStorage: (() => Promise<void>) | undefined;

  private migrated = false;
  private migrationFailure: Error | undefined;
  private readonly roomsRegistry: WorkspaceRoomRegistry;

  constructor(options: WorkspaceStoreKernelOptions) {
    this.store = options.store;
    this.modules = options.modules ?? [];
    this.now = options.now ?? (() => Date.now());
    this.alarmScheduler = options.alarmScheduler;
    this.changeLogRetentionMs = options.changeLogRetentionMs ?? WORKSPACE_CHANGE_LOG_RETENTION_MS;
    this.mutationRetentionMs = options.mutationRetentionMs ?? WORKSPACE_MUTATION_RETENTION_MS;
    this.onCloseMemberSockets = options.onCloseMemberSockets;
    this.onCloseAllSockets = options.onCloseAllSockets;
    this.onBroadcastChanges = options.onBroadcastChanges;
    this.onBroadcastRosterUpdated = options.onBroadcastRosterUpdated;
    this.onPurgeStorage = options.onPurgeStorage;

    this.mutationHandlers = new Map();
    this.queryHandlers = new Map();
    this.bodyAdapters = new Map();
    for (const mod of this.modules) {
      if (mod.mutations) {
        for (const [type, handler] of Object.entries(mod.mutations)) {
          if (this.mutationHandlers.has(type)) {
            throw new Error(`Duplicate WorkspaceStore mutation handler: ${type}`);
          }
          this.mutationHandlers.set(type, handler);
        }
      }
      if (mod.queries) {
        for (const [type, handler] of Object.entries(mod.queries)) {
          if (this.queryHandlers.has(type)) {
            throw new Error(`Duplicate WorkspaceStore query handler: ${type}`);
          }
          this.queryHandlers.set(type, handler);
        }
      }
      if (mod.bodyAdapters) {
        for (const adapter of mod.bodyAdapters) {
          if (this.bodyAdapters.has(adapter.entityType)) {
            throw new Error(`Duplicate WorkspaceStore body adapter: ${adapter.entityType}`);
          }
          this.bodyAdapters.set(adapter.entityType, adapter);
        }
      }
    }

    this.roomsRegistry = {
      register: ({ roomId, entityType, entityId, isOpen }) => {
        this.ensureMigrated();
        if (isOpen !== undefined) {
          this.store.run(
            `INSERT INTO ws_rooms (room_id, entity_type, entity_id, is_open, created_at)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(room_id) DO UPDATE SET
               entity_type = excluded.entity_type,
               entity_id = excluded.entity_id,
               is_open = excluded.is_open`,
            roomId,
            entityType,
            entityId,
            isOpen ? 1 : 0,
            this.now(),
          );
          return;
        }
        this.store.run(
          `INSERT INTO ws_rooms (room_id, entity_type, entity_id, is_open, created_at)
           VALUES (?, ?, ?, 0, ?)
           ON CONFLICT(room_id) DO UPDATE SET
             entity_type = excluded.entity_type,
             entity_id = excluded.entity_id`,
          roomId,
          entityType,
          entityId,
          this.now(),
        );
      },
      setOpen: (roomId, open) => {
        this.ensureMigrated();
        this.store.run("UPDATE ws_rooms SET is_open = ? WHERE room_id = ?", open ? 1 : 0, roomId);
      },
      unregister: (roomId) => {
        this.ensureMigrated();
        this.store.run("DELETE FROM ws_rooms WHERE room_id = ?", roomId);
      },
      list: (filter) => {
        this.ensureMigrated();
        const clauses: string[] = [];
        const bindings: string[] = [];
        if (filter?.entityType !== undefined) {
          clauses.push("entity_type = ?");
          bindings.push(filter.entityType);
        }
        if (filter?.entityId !== undefined) {
          clauses.push("entity_id = ?");
          bindings.push(filter.entityId);
        }
        if (filter?.openOnly === true) {
          clauses.push("is_open = 1");
        }
        const whereSql = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
        const rawRows = this.store.all(
          `SELECT room_id, entity_type, entity_id, is_open, created_at FROM ws_rooms${whereSql} ORDER BY created_at ASC`,
          ...bindings,
        );
        return rawRows.map((raw) => {
          const parsed = roomRowSchema.parse(raw);
          return {
            roomId: parsed.room_id,
            entityType: parsed.entity_type,
            entityId: parsed.entity_id,
            isOpen: parsed.is_open === 1,
            createdAt: parsed.created_at,
          };
        });
      },
    };
  }

  /**
   * Runs all registered kernel and content-module migrations once on first access.
   * Any failure fails closed and refuses all subsequent operations without leaving partial schema.
   */
  ensureMigrated(): void {
    if (this.migrated) return;
    if (this.migrationFailure) {
      throw new WorkspaceStoreError("STORE_UNAVAILABLE", this.migrationFailure.message);
    }
    const sets: NamespaceMigrationSet[] = [WORKSPACE_STORE_KERNEL_MIGRATIONS];
    for (const mod of this.modules) {
      if (mod.migrations) sets.push(mod.migrations);
    }
    try {
      runNamespaceMigrations(this.store, sets, {
        now: this.now,
        allowUnregisteredObjects: this.store.driver === "durable-object",
      });
      this.migrated = true;
    } catch (error) {
      this.migrationFailure = error instanceof Error ? error : new Error(String(error));
      throw new WorkspaceStoreError("STORE_UNAVAILABLE", this.migrationFailure.message);
    }
  }

  get rooms(): WorkspaceRoomRegistry {
    return this.roomsRegistry;
  }

  registerRoom(input: {
    readonly roomId: string;
    readonly entityType: string;
    readonly entityId: string;
    readonly isOpen?: boolean | undefined;
  }): void {
    this.roomsRegistry.register(input);
  }

  setRoomOpen(roomId: string, open: boolean): void {
    this.roomsRegistry.setOpen(roomId, open);
  }

  unregisterRoom(roomId: string): void {
    this.roomsRegistry.unregister(roomId);
  }

  listRooms(filter?: {
    readonly entityType?: string;
    readonly entityId?: string;
    readonly openOnly?: boolean;
  }): WorkspaceRoomRecord[] {
    return this.roomsRegistry.list(filter);
  }

  getRosterVersion(): number {
    this.ensureMigrated();
    return readIntMeta(this.store, "roster_version", 0);
  }

  getWorkspaceId(): string | undefined {
    this.ensureMigrated();
    return readMeta(this.store, "workspace_id");
  }

  getWorkspaceKey(): string {
    this.ensureMigrated();
    return readMeta(this.store, "workspace_key") ?? "";
  }

  isDeleted(): boolean {
    this.ensureMigrated();
    return readMeta(this.store, "deleted_at") !== undefined;
  }

  getMemberRole(accountId: string): WorkspaceRole | null {
    return this.getMemberInfo(accountId)?.role ?? null;
  }

  getMemberInfo(accountId: string): WorkspaceRosterMemberInfo | null {
    this.ensureMigrated();
    if (readMeta(this.store, "deleted_at") !== undefined) return null;
    const raw = this.store.get(
      "SELECT account_id, role, display_name FROM ws_roster WHERE account_id = ?",
      accountId,
    );
    if (!raw) return null;
    const parsed = rosterRowSchema.parse(raw);
    return {
      accountId: parsed.account_id,
      role: parsed.role,
      name: parsed.display_name ?? null,
    };
  }

  /** Reads entity existence, deletion state, and optional markdown seed through the registered body adapter. */
  getEntityBodyState(
    entityType: string,
    entityId: string,
    bodyKind: string,
  ): WorkspaceEntityBodyState {
    this.ensureMigrated();
    if (readMeta(this.store, "deleted_at") !== undefined) {
      return { exists: false, deleted: false, seedMarkdown: null };
    }
    const adapter = this.bodyAdapters.get(entityType);
    if (!adapter) {
      return { exists: false, deleted: false, seedMarkdown: null };
    }
    return this.store.transaction((tx) => adapter.getBodyState(tx, entityId, bodyKind));
  }

  /**
   * Writes a derived markdown snapshot back to the owning content module inside a single transaction
   * and broadcasts any emitted change records to connected Workspace sync clients.
   */
  async applyEntityBodySnapshot(input: {
    readonly entityType: string;
    readonly entityId: string;
    readonly bodyKind: string;
    readonly markdown: string;
  }): Promise<boolean> {
    this.ensureMigrated();
    if (readMeta(this.store, "deleted_at") !== undefined) return false;
    const adapter = this.bodyAdapters.get(input.entityType);
    if (!adapter) return false;
    const hookCtx = this.createHookContext(this.now());
    await hookCtx.runSystemTransaction((txCtx) => {
      adapter.applyBodyMarkdownSnapshot(txCtx, {
        entityId: input.entityId,
        bodyKind: input.bodyKind,
        markdown: input.markdown,
      });
    });
    return true;
  }

  private createHookContext(now: number): WorkspaceHookContext {
    const workspaceId = readMeta(this.store, "workspace_id") ?? "";
    const workspaceKey = readMeta(this.store, "workspace_key") ?? "";
    return {
      workspaceId,
      workspaceKey,
      now,
      store: this.store,
      rooms: this.roomsRegistry,
      runSystemTransaction: async <T>(fn: (txCtx: WorkspaceSystemTxContext) => T): Promise<T> => {
        const emittedChanges: WorkspaceChangeRecord[] = [];
        const lifecycleEvents: WorkspaceEntityLifecycleEvent[] = [];
        let alarmTouched = false;
        const result = this.store.transaction((tx) => {
          const txCtx: WorkspaceSystemTxContext = {
            workspaceId,
            workspaceKey,
            now,
            tx,
            nextCounter: (name) => nextCounterTx(tx, name),
            clearProjectReferences: (projectId) => {
              for (const mod of this.modules) mod.onClearProjectReferences?.(txCtx, projectId);
            },
            emitChange: (change) => {
              const record = emitChangeTx(tx, null, now, change);
              emittedChanges.push(record);
              return record;
            },
            emitLifecycleEvent: (event) => {
              lifecycleEvents.push(event);
              if (event.kind === "entity_purged") {
                alarmTouched = true;
                setAlarmTx(tx, entityPurgeAlarmOwner(event), now + ENTITY_PURGE_RETRY_MS);
              }
            },
            scheduleAlarm: (owner, atMs) => {
              alarmTouched = true;
              setAlarmTx(tx, owner, atMs);
            },
            cancelAlarm: (owner) => {
              alarmTouched = true;
              deleteAlarmTx(tx, owner);
            },
          };
          const out = fn(txCtx);
          if (emittedChanges.length > 0) {
            alarmTouched = true;
            scheduleNextRetentionAlarmTx(tx, this.changeLogRetentionMs, this.mutationRetentionMs);
          }
          return out;
        });
        if (alarmTouched) await this.syncDurableAlarm();
        if (emittedChanges.length > 0) this.onBroadcastChanges?.(emittedChanges);
        await this.dispatchEntityLifecycleEvents(lifecycleEvents, now);
        return result;
      },
      scheduleAlarm: async (owner, atMs) => {
        this.store.transaction((tx) => setAlarmTx(tx, owner, atMs));
        await this.syncDurableAlarm();
      },
      cancelAlarm: async (owner) => {
        this.store.transaction((tx) => deleteAlarmTx(tx, owner));
        await this.syncDurableAlarm();
      },
    };
  }

  private async syncDurableAlarm(): Promise<void> {
    if (!this.alarmScheduler) return;
    const raw = this.store.get(
      "SELECT owner, scheduled_at FROM ws_alarms ORDER BY scheduled_at ASC LIMIT 1",
    );
    if (!raw) {
      await this.alarmScheduler.deleteAlarm();
      return;
    }
    const next = alarmRowSchema.parse(raw);
    await this.alarmScheduler.setAlarm(next.scheduled_at);
  }

  private async dispatchEntityLifecycleEvents(
    events: readonly WorkspaceEntityLifecycleEvent[],
    now: number,
  ): Promise<void> {
    if (events.length === 0) return;
    const hookCtx = this.createHookContext(now);
    for (const event of events) {
      if (event.kind === "entity_purged") {
        await this.dispatchEntityPurge(hookCtx, event);
        continue;
      }
      for (const mod of this.modules) {
        if (!mod.hooks) continue;
        if (event.kind === "entity_deleted") {
          await mod.hooks.onEntityDeleted?.(hookCtx, {
            entityType: event.entityType,
            entityId: event.entityId,
            actorAccountId: event.actorAccountId,
          });
        } else if (event.kind === "entity_restored") {
          await mod.hooks.onEntityRestored?.(hookCtx, {
            entityType: event.entityType,
            entityId: event.entityId,
            actorAccountId: event.actorAccountId,
          });
        }
      }
    }
  }

  private async dispatchEntityPurge(
    ctx: WorkspaceHookContext,
    target: Pick<WorkspaceEntityLifecycleEvent, "entityType" | "entityId">,
  ): Promise<void> {
    const { entityId, entityType } = target;
    try {
      for (const mod of this.modules) {
        await mod.hooks?.onEntityPurged?.(ctx, { entityId, entityType });
      }
    } catch (error) {
      console.warn("Workspace entity purge cleanup will retry", { entityType, entityId, error });
      return;
    }
    await ctx.cancelAlarm(entityPurgeAlarmOwner(target));
  }

  /**
   * Reconciles a pushed or D1-read roster snapshot into `WorkspaceStore`.
   * Commits roster + metadata + purge-alarm state atomically, then invokes post-commit lifecycle hooks
   * and closes revoked sockets.
   */
  async applyRosterSnapshot(
    snapshot: WorkspaceRosterSnapshot,
    options?: { readonly init?: boolean },
  ): Promise<boolean> {
    this.ensureMigrated();
    const now = this.now();

    const diff = this.store.transaction((tx) => {
      const localVersion = readIntMeta(tx, "roster_version", 0);
      const isCold = readMeta(tx, "workspace_id") === undefined;
      if (!isCold && localVersion >= snapshot.rosterVersion) {
        return null;
      }

      const previousKey = readMeta(tx, "workspace_key") ?? snapshot.workspaceKey;
      const previousDeletedAt = readMeta(tx, "deleted_at");
      const wasDeleted = previousDeletedAt !== undefined;
      const isDeleted = snapshot.deletedAt !== null;

      const prevMembers = new Map<
        string,
        { readonly role: WorkspaceRole; readonly name: string | null }
      >();
      for (const raw of tx.all("SELECT account_id, role, display_name FROM ws_roster")) {
        const parsed = rosterRowSchema.parse(raw);
        prevMembers.set(parsed.account_id, {
          role: parsed.role,
          name: parsed.display_name ?? null,
        });
      }

      const nextMembers = new Map<
        string,
        { readonly role: WorkspaceRole; readonly name: string | null }
      >();
      for (const member of snapshot.members) {
        const prevName = prevMembers.get(member.accountId)?.name ?? null;
        nextMembers.set(member.accountId, {
          role: member.role,
          name: member.name ?? prevName,
        });
      }

      const joined: Array<{ readonly accountId: string; readonly role: WorkspaceRole }> = [];
      const removed: Array<{
        readonly accountId: string;
        readonly previousRole: WorkspaceRole;
        readonly previousName: string | null;
      }> = [];
      const roleChanged: Array<{
        readonly accountId: string;
        readonly previousRole: WorkspaceRole;
        readonly nextRole: WorkspaceRole;
        readonly previousName: string | null;
      }> = [];

      for (const [accountId, nextMember] of nextMembers) {
        const previous = prevMembers.get(accountId);
        if (previous === undefined) {
          if (!isCold) joined.push({ accountId, role: nextMember.role });
        } else if (previous.role !== nextMember.role) {
          roleChanged.push({
            accountId,
            previousRole: previous.role,
            nextRole: nextMember.role,
            previousName: previous.name,
          });
        }
      }

      for (const [accountId, previous] of prevMembers) {
        if (!nextMembers.has(accountId)) {
          removed.push({
            accountId,
            previousRole: previous.role,
            previousName: previous.name,
          });
        }
      }

      writeMeta(tx, "workspace_id", snapshot.workspaceId);
      writeMeta(tx, "workspace_key", snapshot.workspaceKey);
      writeMeta(tx, "roster_version", String(snapshot.rosterVersion));
      if (snapshot.deletedAt !== null) {
        writeMeta(tx, "deleted_at", String(snapshot.deletedAt));
        setAlarmTx(tx, KERNEL_PURGE_ALARM_OWNER, snapshot.deletedAt + WORKSPACE_RESTORE_WINDOW_MS);
      } else {
        deleteMeta(tx, "deleted_at");
        deleteAlarmTx(tx, KERNEL_PURGE_ALARM_OWNER);
      }

      tx.run("DELETE FROM ws_roster");
      for (const [accountId, member] of nextMembers) {
        tx.run(
          "INSERT INTO ws_roster (account_id, role, display_name, updated_at) VALUES (?, ?, ?, ?)",
          accountId,
          member.role,
          member.name,
          now,
        );
      }

      return {
        wasCold: isCold,
        becameDeleted: !wasDeleted && isDeleted,
        becameRestored: wasDeleted && !isDeleted,
        keyChanged: !isCold && previousKey !== snapshot.workspaceKey,
        nextMembers,
        joined,
        removed,
        roleChanged,
      };
    });

    if (!diff) return false;

    await this.syncDurableAlarm();

    const hookCtx = this.createHookContext(now);

    if ((options?.init ?? true) && diff.wasCold && snapshot.deletedAt === null) {
      for (const mod of this.modules) {
        await mod.hooks?.onWorkspaceInitialized?.(hookCtx);
      }
    }

    if (diff.becameDeleted && snapshot.deletedAt !== null) {
      await this.onCloseAllSockets?.("workspace_deleted");
      for (const mod of this.modules) {
        await mod.hooks?.onWorkspaceDeleted?.(hookCtx, { deletedAt: snapshot.deletedAt });
      }
    } else if (diff.becameRestored) {
      for (const mod of this.modules) {
        await mod.hooks?.onWorkspaceRestored?.(hookCtx);
      }
    }

    for (const member of diff.joined) {
      for (const mod of this.modules) {
        await mod.hooks?.onMemberJoined?.(hookCtx, member);
      }
    }

    for (const member of diff.removed) {
      await this.onCloseMemberSockets?.(member.accountId, "member_removed");
      for (const mod of this.modules) {
        await mod.hooks?.onMemberRemoved?.(hookCtx, member);
      }
    }

    for (const change of diff.roleChanged) {
      this.onBroadcastRosterUpdated?.(change.accountId, {
        workspaceKey: snapshot.workspaceKey,
        role: change.nextRole,
      });
      for (const mod of this.modules) {
        await mod.hooks?.onMemberRoleChanged?.(hookCtx, change);
      }
    }

    if (diff.keyChanged) {
      for (const [accountId, member] of diff.nextMembers) {
        this.onBroadcastRosterUpdated?.(accountId, {
          workspaceKey: snapshot.workspaceKey,
          role: member.role,
        });
      }
    }

    return true;
  }

  /**
   * Executes a single content-module mutation inside one SQLite transaction:
   * checks live Workspace + membership + role, deduplicates by `mutationId`, invokes the handler,
   * records `ws_mutations`, commits, then dispatches post-commit lifecycle hooks and broadcasts.
   */
  async executeMutation(input: {
    readonly accountId: string;
    readonly mutationId: string;
    readonly type: string;
    readonly payload: unknown;
    readonly excludeSocketId?: string | undefined;
  }): Promise<WorkspaceMutateOutput> {
    this.ensureMigrated();
    const now = this.now();

    const committed = this.store.transaction((tx) => {
      const workspaceId = readMeta(tx, "workspace_id");
      const deletedAt = readMeta(tx, "deleted_at");
      if (!workspaceId || deletedAt !== undefined) {
        throw new WorkspaceStoreError("NOT_FOUND", "Workspace not found.");
      }
      const memberRaw = tx.get(
        "SELECT account_id, role, display_name FROM ws_roster WHERE account_id = ?",
        input.accountId,
      );
      if (!memberRaw) {
        throw new WorkspaceStoreError("NOT_FOUND", "Workspace not found.");
      }
      const actorRow = rosterRowSchema.parse(memberRaw);
      const actorRole = actorRow.role;
      const actorName = actorRow.display_name ?? null;
      if (actorRole === "guest") {
        throw new WorkspaceStoreError("GUEST_READ_ONLY", "Guests have read-only access.");
      }

      // Idempotency check by mutationId.
      const existingRaw = tx.get(
        "SELECT seq, result_json, changes_json FROM ws_mutations WHERE mutation_id = ?",
        input.mutationId,
      );
      if (existingRaw) {
        const existing = mutationRowSchema.parse(existingRaw);
        const parsedChanges = changeRecordListSchema.safeParse(
          JSON.parse(existing.changes_json) as unknown,
        );
        return {
          output: {
            mutationId: input.mutationId,
            seq: existing.seq,
            result: JSON.parse(existing.result_json) as unknown,
            changes: parsedChanges.success ? parsedChanges.data : ([] as WorkspaceChangeRecord[]),
            deduplicated: true,
          },
          lifecycleEvents: [] as WorkspaceEntityLifecycleEvent[],
          alarmTouched: false,
        };
      }

      const handler = this.mutationHandlers.get(input.type);
      if (!handler) {
        throw new WorkspaceStoreError("INVALID_MUTATION", `Unknown mutation type: ${input.type}`);
      }

      const workspaceKey = readMeta(tx, "workspace_key") ?? "";
      const emittedChanges: WorkspaceChangeRecord[] = [];
      const lifecycleEvents: WorkspaceEntityLifecycleEvent[] = [];
      let alarmTouched = false;

      const ctx: WorkspaceMutationContext = {
        workspaceId,
        workspaceKey,
        actorAccountId: input.accountId,
        actorRole,
        actorName,
        mutationId: input.mutationId,
        now,
        tx,
        hasPendingEntityPurge: (entityType, entityId) =>
          tx.get(
            "SELECT 1 FROM ws_alarms WHERE owner = ?",
            entityPurgeAlarmOwner({ entityType, entityId }),
          ) !== undefined,
        getMember: (targetAccountId) => {
          const row = tx.get(
            "SELECT account_id, role, display_name FROM ws_roster WHERE account_id = ?",
            targetAccountId,
          );
          if (!row) return null;
          const parsed = rosterRowSchema.parse(row);
          return {
            accountId: parsed.account_id,
            role: parsed.role,
            name: parsed.display_name ?? null,
          };
        },
        nextCounter: (name) => nextCounterTx(tx, name),
        emitChange: (change) => {
          const record = emitChangeTx(tx, input.accountId, now, change);
          emittedChanges.push(record);
          return record;
        },
        emitLifecycleEvent: (event) => {
          lifecycleEvents.push(event);
          if (event.kind === "entity_purged") {
            alarmTouched = true;
            setAlarmTx(tx, entityPurgeAlarmOwner(event), now + ENTITY_PURGE_RETRY_MS);
          }
        },
        scheduleAlarm: (owner, atMs) => {
          alarmTouched = true;
          setAlarmTx(tx, owner, atMs);
        },
        cancelAlarm: (owner) => {
          alarmTouched = true;
          deleteAlarmTx(tx, owner);
        },
      };

      const result = handler(ctx, input.payload);
      const seq = readIntMeta(tx, "seq", 0);

      tx.run(
        `INSERT INTO ws_mutations (mutation_id, mutation_type, actor_account_id, seq, result_json, changes_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        input.mutationId,
        input.type,
        input.accountId,
        seq,
        JSON.stringify(result ?? null),
        JSON.stringify(emittedChanges),
        now,
      );

      // Prune expired change log & mutation idempotency entries and schedule next retention alarm.
      pruneExpiredRetentionTx(tx, now, this.changeLogRetentionMs, this.mutationRetentionMs);
      alarmTouched = true;

      return {
        output: {
          mutationId: input.mutationId,
          seq,
          result: result ?? null,
          changes: emittedChanges,
          deduplicated: false,
        },
        lifecycleEvents,
        alarmTouched,
      };
    });

    if (committed.alarmTouched) {
      await this.syncDurableAlarm();
    }

    if (!committed.output.deduplicated) {
      await this.dispatchEntityLifecycleEvents(committed.lifecycleEvents, now);
      if (committed.output.changes.length > 0) {
        this.onBroadcastChanges?.(committed.output.changes, input.excludeSocketId);
      }
    }

    return committed.output;
  }

  /**
   * Returns deltas since `sinceSeq`, or a full snapshot when `sinceSeq === 0` or older than the retained window.
   */
  pull(input: {
    readonly accountId: string;
    readonly sinceSeq: number;
  }): Promise<WorkspacePullOutput> {
    this.ensureMigrated();
    const output = this.store.transaction<WorkspacePullOutput>((tx) => {
      const workspaceId = readMeta(tx, "workspace_id");
      const deletedAt = readMeta(tx, "deleted_at");
      if (!workspaceId || deletedAt !== undefined) {
        throw new WorkspaceStoreError("NOT_FOUND", "Workspace not found.");
      }
      const memberRaw = tx.get(
        "SELECT account_id, role FROM ws_roster WHERE account_id = ?",
        input.accountId,
      );
      if (!memberRaw) {
        throw new WorkspaceStoreError("NOT_FOUND", "Workspace not found.");
      }
      const role = rosterRowSchema.parse(memberRaw).role;
      const workspaceKey = readMeta(tx, "workspace_key") ?? "";
      const currentSeq = readIntMeta(tx, "seq", 0);
      const retentionCutoff = this.now() - this.changeLogRetentionMs;

      const minSeqRow = tx.get(
        "SELECT MIN(seq) AS min_seq FROM ws_changes WHERE created_at > ?",
        retentionCutoff,
      );
      const minRetainedSeq = minSeqRow ? minSeqRowSchema.parse(minSeqRow).min_seq : null;

      const canServeDelta =
        input.sinceSeq > 0 &&
        input.sinceSeq <= currentSeq &&
        (input.sinceSeq === currentSeq ||
          (minRetainedSeq !== null && input.sinceSeq >= minRetainedSeq - 1));

      if (canServeDelta) {
        const rows = tx.all(
          `SELECT seq, collection, op, entity_id, payload, actor_account_id, created_at
           FROM ws_changes
           WHERE seq > ? AND created_at > ?
           ORDER BY seq ASC`,
          input.sinceSeq,
          retentionCutoff,
        );
        const changes: WorkspaceChangeRecord[] = rows.map((raw) => {
          const parsed = changeRowSchema.parse(raw);
          return {
            seq: parsed.seq,
            collection: parsed.collection,
            op: parsed.op,
            entityId: parsed.entity_id,
            payload: parsed.payload !== null ? (JSON.parse(parsed.payload) as unknown) : null,
            actorAccountId: parsed.actor_account_id,
            createdAt: parsed.created_at,
          };
        });
        return {
          mode: "delta",
          seq: currentSeq,
          workspaceKey,
          role,
          changes,
        };
      }

      const collections: WorkspaceSnapshotCollection[] = [];
      for (const mod of this.modules) {
        if (!mod.readSnapshot) continue;
        for (const chunk of mod.readSnapshot(tx, workspaceKey)) {
          collections.push(chunk);
        }
      }
      return {
        mode: "snapshot",
        seq: currentSeq,
        workspaceKey,
        role,
        collections: sortSnapshotCollections(collections),
      };
    });
    return Promise.resolve(output);
  }

  /** Runs an on-demand module query (e.g. Task timeline, description revisions, number lookup). */
  query(input: {
    readonly accountId: string;
    readonly type: string;
    readonly payload: unknown;
  }): Promise<unknown> {
    this.ensureMigrated();
    const workspaceId = readMeta(this.store, "workspace_id");
    const deletedAt = readMeta(this.store, "deleted_at");
    if (!workspaceId || deletedAt !== undefined) {
      return Promise.reject(new WorkspaceStoreError("NOT_FOUND", "Workspace not found."));
    }
    const memberRaw = this.store.get(
      "SELECT account_id, role FROM ws_roster WHERE account_id = ?",
      input.accountId,
    );
    if (!memberRaw) {
      return Promise.reject(new WorkspaceStoreError("NOT_FOUND", "Workspace not found."));
    }
    const actorRole = rosterRowSchema.parse(memberRaw).role;
    const handler = this.queryHandlers.get(input.type);
    if (!handler) {
      return Promise.reject(
        new WorkspaceStoreError("INVALID_MUTATION", `Unknown query type: ${input.type}`),
      );
    }
    const workspaceKey = readMeta(this.store, "workspace_key") ?? "";
    try {
      const result = handler(
        {
          workspaceId,
          workspaceKey,
          actorAccountId: input.accountId,
          actorRole,
          now: this.now(),
          store: this.store,
        },
        input.payload,
      );
      return Promise.resolve(result ?? null);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /** Permanently purges the Workspace's DO storage after invoking `onWorkspacePurged` hooks. */
  async purgeWorkspace(): Promise<void> {
    this.ensureMigrated();
    const now = this.now();
    const hookCtx = this.createHookContext(now);
    for (const mod of this.modules) {
      await mod.hooks?.onWorkspacePurged?.(hookCtx);
    }
    await this.onCloseAllSockets?.("workspace_purged");
    await this.onPurgeStorage?.();
    this.migrated = false;
  }

  /** Handles scheduled alarms: Workspace 7-day purge and any content-module alarms. */
  async onAlarm(): Promise<void> {
    this.ensureMigrated();
    const now = this.now();
    const dueRows = this.store
      .all("SELECT owner, scheduled_at FROM ws_alarms WHERE scheduled_at <= ?", now)
      .map((raw) => alarmRowSchema.parse(raw));

    const deletedAtRaw = readMeta(this.store, "deleted_at");
    if (
      deletedAtRaw !== undefined &&
      dueRows.some((row) => row.owner === KERNEL_PURGE_ALARM_OWNER)
    ) {
      const deletedAt = Number.parseInt(deletedAtRaw, 10);
      if (Number.isFinite(deletedAt) && now >= deletedAt + WORKSPACE_RESTORE_WINDOW_MS) {
        await this.purgeWorkspace();
        return;
      }
    }

    const purgeRetries: { entityType: string; entityId: string }[] = [];
    this.store.transaction((tx) => {
      for (const row of dueRows) {
        if (row.owner.startsWith(ENTITY_PURGE_ALARM_PREFIX)) {
          const [entityType, entityId] = entityPurgeTargetSchema.parse(
            JSON.parse(row.owner.slice(ENTITY_PURGE_ALARM_PREFIX.length)),
          );
          purgeRetries.push({ entityType, entityId });
          setAlarmTx(tx, row.owner, now + ENTITY_PURGE_RETRY_MS);
        } else {
          deleteAlarmTx(tx, row.owner);
        }
      }
      pruneExpiredRetentionTx(tx, now, this.changeLogRetentionMs, this.mutationRetentionMs);
    });

    await this.syncDurableAlarm();
    const hookCtx = this.createHookContext(now);
    for (const target of purgeRetries) await this.dispatchEntityPurge(hookCtx, target);
    for (const mod of this.modules) {
      await mod.onAlarm?.(hookCtx);
    }

    await this.syncDurableAlarm();
  }
}
