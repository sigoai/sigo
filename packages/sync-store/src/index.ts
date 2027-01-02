import {
  runNamespaceMigrations,
  type NamespaceMigrationSet,
  type SqliteExecutor,
  type SqliteStore,
} from "@sigo/sqlite-store";

import {
  deleteAlarm,
  pruneRetention,
  readDueAlarms,
  scheduleRetention,
  setAlarm,
  syncAlarm,
  type SyncAlarm,
  type SyncAlarmScheduler,
} from "./alarms.ts";
import {
  appendChange,
  readRecordedMutation,
  readSeq,
  receiptChangesJson,
  redactEntityHistory,
  replayChanges,
  type SyncChangeInput,
  type SyncChangeRecord,
  type SyncEntityRedaction,
  type SyncMutationResult,
  type SyncPullResult,
  type SyncSnapshotCollection,
  type SyncStoredChange,
  syncChangeFor,
} from "./changes.ts";
import { syncStoreMigrations, syncStoreTables, type SyncStoreTables } from "./schema.ts";

export { syncStoreSchemaSql } from "./schema.ts";
export type { SyncAlarm, SyncAlarmScheduler } from "./alarms.ts";
export { appendChange, syncChangeFor } from "./changes.ts";
export type {
  SyncChangeInput,
  SyncChangeRecord,
  SyncEntityRedaction,
  SyncMutationResult,
  SyncPullResult,
  SyncSnapshotCollection,
  SyncStoredChange,
} from "./changes.ts";

export interface SyncOutgoingRow {
  readonly collection: string;
  readonly payload: unknown;
}

export interface SyncStoreOptions {
  /** Scoped schemas have a composite key on (recovery_generation, mutation_id). */
  readonly receiptScope?: { generation(): number; conflict(): Error };
  readonly store: SqliteStore;
  readonly now?: (() => number) | undefined;
  readonly schema?: NamespaceMigrationSet | undefined;
  readonly migrations?: readonly NamespaceMigrationSet[] | undefined;
  readonly changeLogRetentionMs: number;
  readonly mutationRetentionMs: number;
  readonly alarmScheduler?: SyncAlarmScheduler | undefined;
  readonly onMigrationError?: ((error: Error) => Error) | undefined;
  /**
   * Checks every row before it leaves the store: when a change is written, replayed or returned
   * again, and when a snapshot is read. Throwing inside a write rolls it back.
   */
  readonly checkOutgoing?: ((row: SyncOutgoingRow) => void) | undefined;
  /** Receives stored changes: pass each through `syncChangeFor` for the account of every socket. */
  readonly onBroadcastChanges?:
    | ((changes: readonly SyncStoredChange[], excludeSocketId?: string) => void)
    | undefined;
}

export interface SyncWriteContext {
  redactMutationResult(
    type: string,
    operationId: string,
    replacement: unknown,
    exceptMutationId: string | null,
  ): void;
  /** Removes every retained version of an entity. Call it before emitting what is left of it. */
  redactEntityHistory(redaction: SyncEntityRedaction): void;
  readonly tx: SqliteExecutor;
  readonly now: number;
  emitChange(change: SyncChangeInput): SyncChangeRecord;
  scheduleAlarm(owner: string, atMs: number): void;
  cancelAlarm(owner: string): void;
}

export interface SyncMutateInput<Access> {
  readonly mutationId: string;
  readonly type: string;
  readonly actorAccountId: string;
  readonly excludeSocketId?: string | undefined;
  /** Runs inside the transaction before reading an existing mutation receipt. */
  authorize(tx: SqliteExecutor): Access;
  apply(context: SyncWriteContext, access: Access): unknown;
  afterCommit?(now: number): void | Promise<void>;
}

export interface SyncPullInput<Access extends object> {
  readonly sinceSeq: number;
  /** Account the changes are read for. Without one, changes with an audience are withheld. */
  readonly accountId?: string | undefined;
  /** Runs inside the transaction before reading any changes or snapshot data. */
  authorize(tx: SqliteExecutor): Access;
  readSnapshot(tx: SqliteExecutor, access: Access): readonly SyncSnapshotCollection[];
}

/** SQLite-backed sync for a single storage scope. Policy and application data are supplied by the caller. */
export class SyncStore {
  private readonly options: SyncStoreOptions;
  private readonly tables: SyncStoreTables;
  private readonly schema: NamespaceMigrationSet;
  private readonly now: () => number;
  private migrated = false;
  private migrationFailure: Error | undefined;

  constructor(options: SyncStoreOptions) {
    this.options = options;
    this.schema = options.schema ?? syncStoreMigrations;
    this.tables = syncStoreTables(this.schema.prefix);
    this.now = options.now ?? Date.now;
  }

  /** Every migration set of this store, in the order in which they run. */
  get migrationSets(): readonly NamespaceMigrationSet[] {
    return [this.schema, ...(this.options.migrations ?? [])];
  }

  ensureMigrated(): void {
    if (this.migrated) return;
    if (this.migrationFailure) {
      throw this.options.onMigrationError?.(this.migrationFailure) ?? this.migrationFailure;
    }
    try {
      const { store } = this.options;
      runNamespaceMigrations(store, this.migrationSets, {
        now: this.now,
        allowUnregisteredObjects: store.driver === "durable-object",
      });
      this.migrated = true;
    } catch (error) {
      this.migrationFailure = error instanceof Error ? error : new Error(String(error));
      throw this.options.onMigrationError?.(this.migrationFailure) ?? this.migrationFailure;
    }
  }

  resetMigrationState(): void {
    this.migrated = false;
  }

  async pull<Access extends object>(
    input: SyncPullInput<Access>,
  ): Promise<SyncPullResult & Access> {
    this.ensureMigrated();
    return this.options.store.transaction((tx) => {
      const access = input.authorize(tx);
      const seq = readSeq(tx, this.tables.meta);
      const cutoff = this.now() - this.options.changeLogRetentionMs;
      const changes = replayChanges(tx, this.tables.changes, input.sinceSeq, seq, cutoff);
      if (changes !== null) {
        this.checkChanges(changes);
        return {
          ...access,
          mode: "delta",
          seq,
          changes: changes.map((change) => syncChangeFor(change, input.accountId)),
        };
      }
      const collections = [...input.readSnapshot(tx, access)];
      const { checkOutgoing } = this.options;
      if (checkOutgoing) {
        for (const { collection, items } of collections)
          for (const payload of items) checkOutgoing({ collection, payload });
      }
      return { ...access, mode: "snapshot", seq, collections };
    });
  }

  hasMutationReceipt(mutationId: string, actorAccountId: string, type: string): boolean {
    this.ensureMigrated();
    const generation = this.options.receiptScope?.generation();
    return (
      this.options.store.get(
        `SELECT 1 FROM ${this.tables.mutations} WHERE mutation_id = ? AND actor_account_id = ? AND mutation_type = ? ${generation === undefined ? "" : "AND recovery_generation=?"}`,
        mutationId,
        actorAccountId,
        type,
        ...(generation === undefined ? [] : [generation]),
      ) !== undefined
    );
  }

  async mutate<Access>(input: SyncMutateInput<Access>): Promise<SyncMutationResult> {
    this.ensureMigrated();
    const now = this.now();
    const { store, changeLogRetentionMs, mutationRetentionMs } = this.options;
    const output = store.transaction((tx) => {
      const access = input.authorize(tx);
      const scope = this.options.receiptScope;
      const generation = scope?.generation();
      const existing = readRecordedMutation(tx, this.tables, input.mutationId, generation);
      if (existing) {
        const { actorAccountId, type, ...receipt } = existing;
        if (scope && (actorAccountId !== input.actorAccountId || type !== input.type))
          throw scope.conflict();
        this.checkChanges(receipt.changes);
        return receipt;
      }
      const write = this.createWrite(tx, now, input.actorAccountId);
      const result = input.apply(write.context, access) ?? null;
      const seq = readSeq(tx, this.tables.meta);
      tx.run(
        `INSERT INTO ${this.tables.mutations}
         (mutation_id, mutation_type, actor_account_id, seq, result_json, changes_json, created_at${generation === undefined ? "" : ", recovery_generation"})
         VALUES (?, ?, ?, ?, ?, ?, ?${generation === undefined ? "" : ",?"})`,
        input.mutationId,
        input.type,
        input.actorAccountId,
        seq,
        JSON.stringify(result),
        receiptChangesJson(write.changes),
        now,
        ...(generation === undefined ? [] : [generation]),
      );
      pruneRetention(tx, this.tables, now, changeLogRetentionMs, mutationRetentionMs);
      return {
        mutationId: input.mutationId,
        seq,
        result,
        changes: write.changes,
        deduplicated: false,
      };
    });
    if (!output.deduplicated) {
      await this.syncDurableAlarm();
      await input.afterCommit?.(now);
      this.broadcast(output.changes, input.excludeSocketId);
    }
    return {
      ...output,
      changes: output.changes.map((change) => syncChangeFor(change, input.actorAccountId)),
    };
  }

  /** Runs a trusted system write and publishes changes after commit. */
  async write<T>(now: number, fn: (context: SyncWriteContext) => T): Promise<T> {
    this.ensureMigrated();
    const { store, changeLogRetentionMs, mutationRetentionMs } = this.options;
    const { write, result } = store.transaction((tx) => {
      const write = this.createWrite(tx, now, null);
      const result = fn(write.context);
      if (write.changes.length > 0) {
        scheduleRetention(tx, this.tables, changeLogRetentionMs, mutationRetentionMs);
      }
      return { write, result };
    });
    if (write.alarmTouched() || write.changes.length > 0) await this.syncDurableAlarm();
    this.broadcast(write.changes);
    return result;
  }

  private createWrite(
    tx: SqliteExecutor,
    now: number,
    actorAccountId: string | null,
  ): {
    readonly context: SyncWriteContext;
    readonly changes: SyncStoredChange[];
    alarmTouched(): boolean;
  } {
    const changes: SyncStoredChange[] = [];
    let alarmTouched = false;
    return {
      changes,
      alarmTouched: () => alarmTouched,
      context: {
        tx,
        now,
        redactMutationResult: (type, operationId, replacement, exceptMutationId) => {
          tx.run(
            `UPDATE ${this.tables.mutations} SET result_json = ?, changes_json = '[]'
             WHERE mutation_type = ? AND json_extract(result_json, '$.operationId') = ?
               AND mutation_id IS NOT ?`,
            JSON.stringify(replacement),
            type,
            operationId,
            exceptMutationId,
          );
        },
        redactEntityHistory: (redaction) => redactEntityHistory(tx, this.tables, redaction),
        emitChange: (change) => {
          this.checkChanges([change]);
          const record = appendChange(tx, this.tables, change, actorAccountId, now);
          changes.push(record);
          return record;
        },
        scheduleAlarm: (owner, atMs) => {
          alarmTouched = true;
          this.setAlarm(tx, owner, atMs);
        },
        cancelAlarm: (owner) => {
          alarmTouched = true;
          this.deleteAlarm(tx, owner);
        },
      },
    };
  }

  private checkChanges(changes: readonly SyncChangeInput[]): void {
    const { checkOutgoing } = this.options;
    if (!checkOutgoing) return;
    for (const { op, collection, payload } of changes)
      if (op === "upsert") checkOutgoing({ collection, payload });
  }

  private broadcast(changes: readonly SyncStoredChange[], excludeSocketId?: string): void {
    if (changes.length > 0) this.options.onBroadcastChanges?.(changes, excludeSocketId);
  }

  /** Removes the persisted history while the domain's deletion fence is held. */
  clearHistory(tx: SqliteExecutor): void {
    tx.run(`DELETE FROM ${this.tables.meta}`);
    tx.run(`DELETE FROM ${this.tables.changes}`);
    tx.run(`DELETE FROM ${this.tables.mutations}`);
    tx.run(`DELETE FROM ${this.tables.alarms}`);
  }

  hasAlarm(owner: string, tx: SqliteExecutor = this.options.store): boolean {
    return tx.get(`SELECT 1 FROM ${this.tables.alarms} WHERE owner = ?`, owner) !== undefined;
  }

  setAlarm(tx: SqliteExecutor, owner: string, atMs: number): void {
    setAlarm(tx, this.tables.alarms, owner, atMs);
  }

  deleteAlarm(tx: SqliteExecutor, owner: string): void {
    deleteAlarm(tx, this.tables.alarms, owner);
  }

  dueAlarms(now: number): SyncAlarm[] {
    this.ensureMigrated();
    return readDueAlarms(this.options.store, this.tables.alarms, now);
  }

  async processAlarms(
    now: number,
    due: readonly SyncAlarm[] = this.dueAlarms(now),
    nextAlarm?: (alarm: SyncAlarm) => number | undefined,
  ): Promise<void> {
    this.ensureMigrated();
    const { store, changeLogRetentionMs, mutationRetentionMs } = this.options;
    store.transaction((tx) => {
      for (const alarm of due) {
        const next = nextAlarm?.(alarm);
        if (next === undefined) this.deleteAlarm(tx, alarm.owner);
        else this.setAlarm(tx, alarm.owner, next);
      }
      pruneRetention(tx, this.tables, now, changeLogRetentionMs, mutationRetentionMs);
    });
    await this.syncDurableAlarm();
  }

  async syncDurableAlarm(): Promise<void> {
    const { store, alarmScheduler } = this.options;
    if (alarmScheduler) await syncAlarm(store, this.tables.alarms, alarmScheduler);
  }
}
