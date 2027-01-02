import type { NamespaceMigrationSet, SqliteStore } from "@sigo/sqlite-store";
import { SyncStore } from "@sigo/sync-store";

import type { WorkspaceRosterSnapshot } from "../application/workspace-store-port.ts";
import type { WorkspaceRole } from "../contract.ts";
import {
  WORKSPACE_CHANGE_LOG_RETENTION_MS,
  WORKSPACE_MUTATION_RETENTION_MS,
  type WorkspaceMutateOutput,
  type WorkspacePullInput,
  type WorkspacePullOutput,
} from "../sync-contract.ts";
import {
  createHookContext,
  dispatchEntityLifecycleEvents,
  handleKernelAlarm,
  purgeKernelWorkspace,
} from "./workspace-store-kernel-lifecycle.ts";
import { WORKSPACE_STORE_KERNEL_MIGRATIONS } from "./workspace-store-kernel-migrations.ts";
import { executeWorkspaceMutation } from "./workspace-store-kernel-mutations.ts";
import { pullWorkspaceChanges, runWorkspaceQuery } from "./workspace-store-kernel-reads.ts";
import { applyRosterSnapshotToStore } from "./workspace-store-kernel-roster.ts";
import { readIntMeta, readMeta, rosterRowSchema } from "./workspace-store-kernel-sql.ts";
import {
  WorkspaceStoreError,
  type WorkspaceContentModule,
  type WorkspaceEntityBodyAdapter,
  type WorkspaceEntityBodySnapshotInput,
  type WorkspaceEntityBodyState,
  type WorkspaceEntityLifecycleEvent,
  type WorkspaceHookContext,
  type RegisteredWorkspaceMutation,
  type WorkspaceQueryHandler,
  type WorkspaceRoomRecord,
  type WorkspaceRoomRegistry,
  type WorkspaceRosterMemberInfo,
  type WorkspaceStoreKernelOptions,
  type WorkspaceStoreKernelRuntime,
  type WorkspaceSystemTxContext,
} from "./workspace-store-kernel-types.ts";
import { createOutgoingCheck } from "./workspace-store-outgoing-check.ts";
import { createRoomsRegistry } from "./workspace-store-rooms.ts";

// Workspace policy and content modules layered on the SQLite sync store (ADR-0059).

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
  type WorkspaceSnapshotReader,
  type WorkspaceStoreKernelOptions,
  type WorkspaceSystemTxContext,
} from "./workspace-store-kernel-types.ts";
export { WORKSPACE_STORE_KERNEL_MIGRATIONS } from "./workspace-store-kernel-migrations.ts";

export class WorkspaceStoreKernel {
  private readonly store: SqliteStore;
  private readonly modules: readonly WorkspaceContentModule[];
  private readonly mutations: Map<string, RegisteredWorkspaceMutation>;
  private readonly queryHandlers: Map<string, WorkspaceQueryHandler>;
  private readonly bodyAdapters: Map<string, WorkspaceEntityBodyAdapter>;
  private readonly now: () => number;
  private readonly sync: SyncStore;
  private readonly onCloseMemberSockets:
    | ((accountId: string, reason: string) => void | Promise<void>)
    | undefined;
  private readonly onCloseAllSockets: ((reason: string) => void | Promise<void>) | undefined;
  private readonly onBroadcastRosterUpdated:
    | ((
        accountId: string,
        event: { readonly workspaceKey: string; readonly role: WorkspaceRole },
      ) => void)
    | undefined;
  private readonly onPurgeStorage: (() => Promise<void>) | undefined;

  private readonly roomsRegistry: WorkspaceRoomRegistry;
  private readonly runtime: WorkspaceStoreKernelRuntime;

  constructor(options: WorkspaceStoreKernelOptions) {
    this.store = options.store;
    this.modules = options.modules ?? [];
    this.now = options.now ?? (() => Date.now());
    this.sync = new SyncStore({
      store: this.store,
      schema: WORKSPACE_STORE_KERNEL_MIGRATIONS,
      receiptScope: {
        generation: options.recoveryGeneration ?? (() => 1),
        conflict: () =>
          new WorkspaceStoreError("INVALID_MUTATION", "This mutation ID is already in use."),
      },
      migrations: this.modules.flatMap((module) => module.migrations ?? []),
      now: this.now,
      alarmScheduler: options.alarmScheduler,
      changeLogRetentionMs: options.changeLogRetentionMs ?? WORKSPACE_CHANGE_LOG_RETENTION_MS,
      mutationRetentionMs: options.mutationRetentionMs ?? WORKSPACE_MUTATION_RETENTION_MS,
      checkOutgoing: options.verifyOutgoing ? createOutgoingCheck(this.modules) : undefined,
      onBroadcastChanges: options.onBroadcastChanges,
      onMigrationError: (error) => new WorkspaceStoreError("STORE_UNAVAILABLE", error.message),
    });
    this.onCloseMemberSockets = options.onCloseMemberSockets;
    this.onCloseAllSockets = options.onCloseAllSockets;
    this.onBroadcastRosterUpdated = options.onBroadcastRosterUpdated;
    this.onPurgeStorage = options.onPurgeStorage;

    this.mutations = new Map();
    this.queryHandlers = new Map();
    this.bodyAdapters = new Map();
    for (const mod of this.modules) {
      if (mod.mutations) {
        for (const [type, handler] of Object.entries(mod.mutations)) {
          if (this.mutations.has(type)) {
            throw new Error(`Duplicate WorkspaceStore mutation handler: ${type}`);
          }
          this.mutations.set(type, {
            minimumRole: mod.syncContract?.mutations[type]?.minimumRole ?? "member",
            handler,
          });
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
      mutations: this.mutations,
      queryHandlers: this.queryHandlers,
      now: this.now,
      sync: this.sync,
      onCloseMemberSockets: this.onCloseMemberSockets,
      onCloseAllSockets: this.onCloseAllSockets,
      onBroadcastRosterUpdated: this.onBroadcastRosterUpdated,
      onPurgeStorage: this.onPurgeStorage,
      rooms: this.roomsRegistry,
      ensureMigrated: () => this.ensureMigrated(),
      createHookContext: (now) => this.createHookContext(now),
      dispatchEntityLifecycleEvents: (events, now) =>
        this.dispatchEntityLifecycleEvents(events, now),
    };
  }

  /**
   * Runs all registered kernel and content-module migrations once on first access.
   * Any failure fails closed and refuses all subsequent operations without leaving partial schema.
   */
  ensureMigrated(): void {
    this.sync.ensureMigrated();
  }

  /** Every migration set of a Workspace, in the order in which they run. */
  get migrationSets(): readonly NamespaceMigrationSet[] {
    return this.sync.migrationSets;
  }

  /** Migrations queue immediate work at zero. Arm it on a cold read even without a subsequent write. */
  async migrateAndSyncAlarms(): Promise<void> {
    this.ensureMigrated();
    if (this.store.get("SELECT 1 FROM ws_alarms WHERE scheduled_at = 0 LIMIT 1"))
      await this.sync.syncDurableAlarm();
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
      "SELECT account_id, role, display_name FROM ws_roster WHERE account_id = ? AND paused = 0",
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

  async writeSystemContent(
    fn: (context: WorkspaceSystemTxContext) => void,
    options?: { allowDeleted?: boolean },
  ): Promise<void> {
    if (!this.getWorkspaceId() || (this.isDeleted() && !options?.allowDeleted)) return;
    await this.createHookContext(this.now()).runSystemTransaction(fn);
  }

  private createHookContext(now: number): WorkspaceHookContext {
    return createHookContext(this.runtime, now);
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

  hasMutationReceipt(mutationId: string, accountId: string, type: string): boolean {
    return this.sync.hasMutationReceipt(mutationId, accountId, type);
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
    readonly contractVersion?: number;
    readonly excludeSocketId?: string | undefined;
  }): Promise<WorkspaceMutateOutput> {
    return executeWorkspaceMutation(this.runtime, input);
  }

  /**
   * Returns deltas since `sinceSeq`, or a snapshot when `sinceSeq === 0` or older than the retained window.
   */
  pull(input: WorkspacePullInput & { readonly accountId: string }): Promise<WorkspacePullOutput> {
    return pullWorkspaceChanges(this.runtime, input);
  }

  /** Runs an on-demand module query (e.g. Task timeline, Document revisions, number lookup). */
  query(input: {
    readonly accountId: string;
    readonly type: string;
    readonly payload: unknown;
  }): Promise<unknown> {
    return runWorkspaceQuery(this.runtime, input);
  }

  /** Permanently purges the Workspace's DO storage after invoking `onWorkspacePurged` hooks. */
  async purgeWorkspace(workspaceId: string): Promise<void> {
    await purgeKernelWorkspace(this.runtime, workspaceId);
    this.resetAfterErasure();
  }

  /** A retired binding can receive permanent cleanup before the warm instance exits. */
  resetAfterErasure(): void {
    this.sync.resetMigrationState();
  }

  /** Handles scheduled alarms: Workspace 7-day purge and any content-module alarms. */
  onAlarm(): Promise<void> {
    return handleKernelAlarm(this.runtime);
  }

  /** Schedules `owner` for `atMs` only when no alarm for `owner` is already pending in `ws_alarms`. */
  async ensureAlarmScheduled(owner: string, atMs: number): Promise<void> {
    this.ensureMigrated();
    if (this.sync.hasAlarm(owner)) return;
    await this.createHookContext(this.now()).scheduleAlarm(owner, atMs);
  }
}
