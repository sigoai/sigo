import {
  runNamespaceMigrations,
  type NamespaceMigrationSet,
  type SqliteStore,
} from "@sigo/sqlite-store";

import type { WorkspaceRosterSnapshot } from "../application/workspace-store-port.ts";
import type { WorkspaceRole } from "../contract.ts";
import {
  WORKSPACE_CHANGE_LOG_RETENTION_MS,
  WORKSPACE_MUTATION_RETENTION_MS,
  type WorkspaceChangeRecord,
  type WorkspaceMutateOutput,
  type WorkspacePullOutput,
} from "../sync-contract.ts";
import {
  createHookContext,
  dispatchEntityLifecycleEvents,
  handleKernelAlarm,
  purgeKernelWorkspace,
  syncDurableAlarm,
} from "./workspace-store-kernel-lifecycle.ts";
import { WORKSPACE_STORE_KERNEL_MIGRATIONS } from "./workspace-store-kernel-migrations.ts";
import { executeWorkspaceMutation } from "./workspace-store-kernel-mutations.ts";
import { pullWorkspaceChanges, runWorkspaceQuery } from "./workspace-store-kernel-reads.ts";
import { applyRosterSnapshotToStore } from "./workspace-store-kernel-roster.ts";
import { readIntMeta, readMeta, rosterRowSchema } from "./workspace-store-kernel-sql.ts";
import {
  WorkspaceStoreError,
  type WorkspaceAlarmScheduler,
  type WorkspaceContentModule,
  type WorkspaceEntityBodyAdapter,
  type WorkspaceEntityBodySnapshotInput,
  type WorkspaceEntityBodyState,
  type WorkspaceEntityLifecycleEvent,
  type WorkspaceHookContext,
  type WorkspaceMutationHandler,
  type WorkspaceQueryHandler,
  type WorkspaceRoomRecord,
  type WorkspaceRoomRegistry,
  type WorkspaceRosterMemberInfo,
  type WorkspaceStoreKernelOptions,
  type WorkspaceStoreKernelRuntime,
} from "./workspace-store-kernel-types.ts";
import { createRoomsRegistry } from "./workspace-store-rooms.ts";

// Generic per-Workspace Durable Object SQLite kernel (ADR-0059).
// Owns migrations, member roster, monotonic counters, change log (`seq`), `mutationId` idempotency,
// room registry, alarm scheduling, and post-commit lifecycle hooks. Contains zero Task- or Collab-specific logic.
//
// Split by responsibility: schema (workspace-store-kernel-migrations.ts), SQL primitives
// (workspace-store-kernel-sql.ts), rooms (workspace-store-rooms.ts), roster reconciliation
// (workspace-store-kernel-roster.ts), mutations, reads, lifecycle and alarms
// (workspace-store-kernel-mutations.ts, workspace-store-kernel-reads.ts,
// workspace-store-kernel-lifecycle.ts), and public types (workspace-store-kernel-types.ts).

export {
  WorkspaceStoreError,
  type WorkspaceAlarmScheduler,
  type WorkspaceChangeInput,
  type WorkspaceContentModule,
  type WorkspaceEntityBodyAdapter,
  type WorkspaceEntityBodyMentionReference,
  type WorkspaceEntityBodySnapshotInput,
  type WorkspaceEntityBodyState,
  type WorkspaceEntityLifecycleEvent,
  type WorkspaceHookContext,
  type WorkspaceLifecycleHooks,
  type WorkspaceMutationContext,
  type WorkspaceMutationHandler,
  type WorkspaceQueryContext,
  type WorkspaceQueryHandler,
  type WorkspaceRoomRecord,
  type WorkspaceRoomRegistry,
  type WorkspaceRosterMemberInfo,
  type WorkspaceStoreKernelOptions,
  type WorkspaceSystemTxContext,
} from "./workspace-store-kernel-types.ts";
export { WORKSPACE_STORE_KERNEL_MIGRATIONS } from "./workspace-store-kernel-migrations.ts";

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
  private readonly runtime: WorkspaceStoreKernelRuntime;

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

    this.roomsRegistry = createRoomsRegistry({
      store: this.store,
      now: this.now,
      ensureMigrated: () => this.ensureMigrated(),
    });

    this.runtime = {
      store: this.store,
      modules: this.modules,
      mutationHandlers: this.mutationHandlers,
      queryHandlers: this.queryHandlers,
      bodyAdapters: this.bodyAdapters,
      now: this.now,
      alarmScheduler: this.alarmScheduler,
      changeLogRetentionMs: this.changeLogRetentionMs,
      mutationRetentionMs: this.mutationRetentionMs,
      onCloseMemberSockets: this.onCloseMemberSockets,
      onCloseAllSockets: this.onCloseAllSockets,
      onBroadcastChanges: this.onBroadcastChanges,
      onBroadcastRosterUpdated: this.onBroadcastRosterUpdated,
      onPurgeStorage: this.onPurgeStorage,
      rooms: this.roomsRegistry,
      ensureMigrated: () => this.ensureMigrated(),
      createHookContext: (now) => this.createHookContext(now),
      syncDurableAlarm: () => this.syncDurableAlarm(),
      dispatchEntityLifecycleEvents: (events, now) =>
        this.dispatchEntityLifecycleEvents(events, now),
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
    readonly generation?: number | undefined;
  }): void {
    this.roomsRegistry.register(input);
  }

  setRoomOpen(roomId: string, open: boolean): void {
    this.roomsRegistry.setOpen(roomId, open);
  }

  setRoomGeneration(roomId: string, generation: number): void {
    this.roomsRegistry.setGeneration(roomId, generation);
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

  /** Checks room write admission and records the owning module's guard in the same transaction. */
  reserveEntityBodyWrite(
    accountId: string,
    entityType: string,
    entityId: string,
    bodyKind: string,
  ): boolean {
    this.ensureMigrated();
    const adapter = this.bodyAdapters.get(entityType);
    if (!adapter) return false;
    return this.store.transaction((tx) => {
      if (readMeta(tx, "deleted_at") !== undefined) return false;
      const role = this.getMemberRole(accountId);
      if (!role || role === "guest") return false;
      const state = adapter.getBodyState(tx, entityId, bodyKind);
      if (!state.exists || state.deleted) return false;
      adapter.reserveBodyWrite?.(tx, entityId, bodyKind);
      return true;
    });
  }

  /**
   * Writes a derived markdown snapshot back to the owning content module inside a single transaction
   * and broadcasts any emitted change records to connected Workspace sync clients.
   */
  async applyEntityBodySnapshot(
    input: WorkspaceEntityBodySnapshotInput & { readonly entityType: string },
  ): Promise<boolean> {
    this.ensureMigrated();
    if (readMeta(this.store, "deleted_at") !== undefined) return false;
    const adapter = this.bodyAdapters.get(input.entityType);
    if (!adapter) return false;
    const hookCtx = this.createHookContext(this.now());
    const normalizedInput: WorkspaceEntityBodySnapshotInput & { readonly entityType: string } = {
      entityType: input.entityType,
      entityId: input.entityId,
      bodyKind: input.bodyKind,
      markdown: input.markdown,
      ...(input.title !== undefined && { title: input.title }),
      ...(input.plainText !== undefined && { plainText: input.plainText }),
      ...(input.blockCount !== undefined && { blockCount: input.blockCount }),
      ...(input.wordCount !== undefined && { wordCount: input.wordCount }),
      ...(input.lastEditedBy !== undefined && { lastEditedBy: input.lastEditedBy }),
      ...(input.lastEditedAt !== undefined && { lastEditedAt: input.lastEditedAt }),
      ...(input.attachmentIds !== undefined && { attachmentIds: input.attachmentIds }),
      ...(input.mentions !== undefined && { mentions: input.mentions }),
    };
    await hookCtx.runSystemTransaction((txCtx) => {
      adapter.applyBodyMarkdownSnapshot(txCtx, normalizedInput);
      for (const mod of this.modules) {
        mod.onBodySettled?.(txCtx, normalizedInput);
      }
    });
    return true;
  }

  private createHookContext(now: number): WorkspaceHookContext {
    return createHookContext(this.runtime, now);
  }

  private syncDurableAlarm(): Promise<void> {
    return syncDurableAlarm(this.runtime);
  }

  private dispatchEntityLifecycleEvents(
    events: readonly WorkspaceEntityLifecycleEvent[],
    now: number,
  ): Promise<void> {
    return dispatchEntityLifecycleEvents(this.runtime, events, now);
  }

  /**
   * Reconciles a pushed or D1-read roster snapshot into `WorkspaceStore`.
   * Commits roster + metadata + purge-alarm state atomically, then invokes post-commit lifecycle hooks
   * and closes revoked sockets.
   */
  applyRosterSnapshot(
    snapshot: WorkspaceRosterSnapshot,
    options?: { readonly init?: boolean },
  ): Promise<boolean> {
    return applyRosterSnapshotToStore(this.runtime, snapshot, options);
  }

  /**
   * Executes a single content-module mutation inside one SQLite transaction:
   * checks live Workspace + membership + role, deduplicates by `mutationId`, invokes the handler,
   * records `ws_mutations`, commits, then dispatches post-commit lifecycle hooks and broadcasts.
   */
  executeMutation(input: {
    readonly accountId: string;
    readonly mutationId: string;
    readonly type: string;
    readonly payload: unknown;
    readonly internal?: boolean;
    readonly excludeSocketId?: string | undefined;
  }): Promise<WorkspaceMutateOutput> {
    return executeWorkspaceMutation(this.runtime, input);
  }

  /**
   * Returns deltas since `sinceSeq`, or a full snapshot when `sinceSeq === 0` or older than the retained window.
   */
  pull(input: {
    readonly accountId: string;
    readonly sinceSeq: number;
  }): Promise<WorkspacePullOutput> {
    return pullWorkspaceChanges(this.runtime, input);
  }

  /** Runs an on-demand module query (e.g. Task timeline, description revisions, number lookup). */
  query(input: {
    readonly accountId: string;
    readonly type: string;
    readonly payload: unknown;
  }): Promise<unknown> {
    return runWorkspaceQuery(this.runtime, input);
  }

  /** Permanently purges the Workspace's DO storage after invoking `onWorkspacePurged` hooks. */
  async purgeWorkspace(): Promise<void> {
    await purgeKernelWorkspace(this.runtime);
    this.migrated = false;
  }

  /** Handles scheduled alarms: Workspace 7-day purge and any content-module alarms. */
  onAlarm(): Promise<void> {
    return handleKernelAlarm(this.runtime);
  }

  /** Schedules `owner` for `atMs` only when no alarm for `owner` is already pending in `ws_alarms`. */
  async ensureAlarmScheduled(owner: string, atMs: number): Promise<void> {
    this.ensureMigrated();
    const existing = this.store.get("SELECT 1 FROM ws_alarms WHERE owner = ?", owner);
    if (existing) return;
    await this.createHookContext(this.now()).scheduleAlarm(owner, atMs);
  }
}
