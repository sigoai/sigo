import { runNamespaceMigrations, type SqliteStore } from "@sigo/sqlite-store";
import { toBase64UrlEncoded } from "lib0/buffer";
import * as Y from "yjs";

import { COLLAB_SCHEMA_VERSION, ensureYDocBlockIds } from "./block-ids.ts";
import type { CollabRoomStats } from "./generation-contract.ts";
import {
  DescriptionConversionStorage,
  writeDescriptionConversionReceipt,
  type DescriptionConversionReceipt,
} from "./room-description-conversion-storage.ts";
import { COLLAB_MAX_STATE_BYTES, COLLAB_XML_FRAGMENT_NAME, markdownToYjsState } from "./schema.ts";
import {
  commitGenerationCompactionTx,
  readGenerationMeta,
  readRoomStatsTx,
} from "./server-generation.ts";
import {
  COLLAB_ROOM_DO_MIGRATIONS,
  parseEditorsJson,
  parseEditorNamesJson,
  parseMaxSeqRow,
  parseOptionalInt,
  parseSnapshotRow,
  parseUpdateLogRow,
  readMeta,
  toUint8Array,
  writeMeta,
  type CollabRevisionPendingState,
  type CollabSchemaMigrationResult,
  type LoadedCollabState,
} from "./server-schema.ts";
import { checkMergedUpdateSize } from "./server-updates.ts";
import { TaskEditStorage } from "./task-edit-storage.ts";
import { COLLAB_TITLE_FRAGMENT_NAME, yDocSeedTitle } from "./title-fragment.ts";

// Server-side SQLite durability engine for `CollabRoom` (update log + compacted snapshot + one-time markdown seeding)
// and Description revision persistence for `WorkspaceStore` (inline SQLite + R2 overflow) (ADR-0060).
// Kept free of `cloudflare:workers` so it runs identically in Node unit tests and Cloudflare Workers.

export type {
  CollabRevisionPendingState,
  CollabSchemaMigrationResult,
  LoadedCollabState,
} from "./server-schema.ts";

/**
 * Durable SQLite storage for a single `CollabRoom`:
 * - Every accepted Yjs update is appended to `collab_update_log` BEFORE broadcast.
 * - `compact()` folds the log into `collab_snapshot` and trims compacted log rows atomically.
 * - `loadIntoDoc()` replays snapshot + log tail on every DO wake so eviction/restart loses zero edits.
 * - `seedOnceFromMarkdown()` seeds from markdown at most once when empty.
 */
export class CollabRoomStorage {
  readonly taskEdits: TaskEditStorage;
  readonly descriptionConversions: DescriptionConversionStorage;
  private readonly store: SqliteStore;
  private migrated = false;

  constructor(store: SqliteStore) {
    this.store = store;
    this.taskEdits = new TaskEditStorage(store);
    this.descriptionConversions = new DescriptionConversionStorage(store);
  }

  ensureMigrated(now: () => number = () => Date.now()): void {
    if (this.migrated) return;
    runNamespaceMigrations(this.store, [COLLAB_ROOM_DO_MIGRATIONS], { now });
    this.migrated = true;
  }

  /** Room-local trust anchor for detached editor bases. Erased with this room's SQLite storage. */
  documentEditKey(): string {
    this.ensureMigrated();
    return this.store.transaction((tx) => {
      const existing = readMeta(tx, "document_edit_key");
      if (existing) return existing;
      const key = toBase64UrlEncoded(crypto.getRandomValues(new Uint8Array(32)));
      writeMeta(tx, "document_edit_key", key);
      return key;
    });
  }

  resetMigrationFlag(): void {
    this.migrated = false;
  }

  /** Restores `doc` from the compacted snapshot plus every subsequent row in `collab_update_log`. */
  loadIntoDoc(doc: Y.Doc): LoadedCollabState {
    this.ensureMigrated();
    return this.store.transaction((tx) => {
      let hasPersistedState = false;
      let compactedSeq = 0;

      const snapRaw = tx.get("SELECT state, compacted_seq FROM collab_snapshot WHERE id = 1");
      if (snapRaw) {
        const snap = parseSnapshotRow(snapRaw);
        const bytes = toUint8Array(snap.state);
        if (bytes.byteLength > 0) {
          Y.applyUpdate(doc, bytes, "collab-storage-load");
        }
        compactedSeq = snap.compacted_seq;
        hasPersistedState = true;
      }

      const logRows = tx.all(
        "SELECT seq, update_blob FROM collab_update_log WHERE seq > ? ORDER BY seq ASC",
        compactedSeq,
      );
      let latestSeq = compactedSeq;
      for (const raw of logRows) {
        const row = parseUpdateLogRow(raw);
        const bytes = toUint8Array(row.update_blob);
        if (bytes.byteLength > 0) {
          Y.applyUpdate(doc, bytes, "collab-storage-load");
        }
        latestSeq = row.seq;
        hasPersistedState = true;
      }

      const seeded = readMeta(tx, "seeded") === "1";
      const schemaVersion = parseOptionalInt(readMeta(tx, "schema_version")) ?? 1;
      const generation = readGenerationMeta(tx);
      const revisionDirty = readMeta(tx, "revision_dirty") === "1";
      const snapshotDirty = readMeta(tx, "snapshot_dirty") === "1";
      const compactionDirty = readMeta(tx, "compaction_dirty") === "1";
      const stateBytes =
        parseOptionalInt(readMeta(tx, "state_bytes")) ?? Y.encodeStateAsUpdate(doc).byteLength;
      const revisionEditors = parseEditorsJson(readMeta(tx, "revision_editors_json"));
      const revisionEditorNames = parseEditorNamesJson(readMeta(tx, "revision_editor_names_json"));
      const lastEditAt = parseOptionalInt(readMeta(tx, "revision_last_edit_at"));

      return {
        hasPersistedState,
        seeded,
        schemaVersion,
        generation,
        latestSeq,
        revisionDirty,
        snapshotDirty,
        compactionDirty,
        stateBytes,
        revisionEditors,
        revisionEditorNames,
        lastEditAt,
      };
    });
  }

  /**
   * One-time body schema migration on room load (ADR-0069): backfills missing/duplicate `blockId`
   * attributes on legacy bodies without altering content, markdown snapshots, or revision dirtiness.
   */
  migrateSchemaIfNeeded(
    doc: Y.Doc,
    now: number,
    field: string = COLLAB_XML_FRAGMENT_NAME,
  ): CollabSchemaMigrationResult {
    this.ensureMigrated();
    return this.store.transaction((tx) => {
      const currentVersion = parseOptionalInt(readMeta(tx, "schema_version")) ?? 1;
      if (currentVersion >= COLLAB_SCHEMA_VERSION) {
        return { migrated: false, backfilled: false };
      }
      const fixupUpdate = ensureYDocBlockIds(doc, { field, origin: "collab-schema-migrate" });
      if (fixupUpdate !== null) {
        const snapRaw = tx.get("SELECT state, compacted_seq FROM collab_snapshot WHERE id = 1");
        const compactedSeq = snapRaw ? parseSnapshotRow(snapRaw).compacted_seq : 0;
        const maxRaw = tx.get("SELECT MAX(seq) AS max_seq FROM collab_update_log");
        const logMaxSeq = (maxRaw ? parseMaxSeqRow(maxRaw).max_seq : null) ?? 0;
        const nextSeq = Math.max(compactedSeq, logMaxSeq) + 1;
        tx.run(
          "INSERT INTO collab_update_log (seq, update_blob, actor_account_id, created_at) VALUES (?, ?, ?, ?)",
          nextSeq,
          fixupUpdate,
          null,
          now,
        );
      }
      writeMeta(tx, "schema_version", String(COLLAB_SCHEMA_VERSION));
      return { migrated: true, backfilled: fixupUpdate !== null };
    });
  }

  /**
   * Seeds `doc` from initial markdown and/or initial Document title AT MOST ONCE when the room has
   * no persisted Yjs state and has not been seeded yet.
   * Persists the initial Yjs update to `collab_update_log` and marks `seeded = 1` atomically.
   */
  seedOnce(
    doc: Y.Doc,
    seed: {
      readonly markdown?: string | null | undefined;
      readonly title?: string | null | undefined;
    },
    now: number,
    actorAccountId: string | null = null,
    maxBytes: number = COLLAB_MAX_STATE_BYTES,
    field: string = COLLAB_XML_FRAGMENT_NAME,
  ): boolean {
    this.ensureMigrated();
    const markdown = seed.markdown ?? "";
    const title = seed.title ?? "";
    const hasMarkdown = markdown.trim().length > 0;
    const hasTitle = title.trim().length > 0;
    if (!hasMarkdown && !hasTitle) return false;

    return this.store.transaction((tx) => {
      if (readMeta(tx, "seeded") === "1") return false;
      const snapExists = tx.get("SELECT id FROM collab_snapshot WHERE id = 1");
      if (snapExists) return false;
      const logExists = tx.get("SELECT seq FROM collab_update_log LIMIT 1");
      if (logExists) return false;

      if (hasMarkdown && doc.getXmlFragment(field).length > 0) return false;
      const updates: Uint8Array[] = [];
      if (hasMarkdown) {
        updates.push(markdownToYjsState(markdown, field));
      }
      if (hasTitle && doc.getXmlFragment(COLLAB_TITLE_FRAGMENT_NAME).length === 0) {
        const tempDoc = new Y.Doc();
        try {
          const titleUpdate = yDocSeedTitle(tempDoc, title, "collab-seed");
          if (titleUpdate) updates.push(titleUpdate);
        } finally {
          tempDoc.destroy();
        }
      }
      if (updates.length === 0) return false;
      const update = updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates);
      if (!checkMergedUpdateSize(doc, update, maxBytes).allowed) {
        throw new Error("Initial content exceeds the collaboration size limit.");
      }

      tx.run(
        "INSERT INTO collab_update_log (update_blob, actor_account_id, created_at) VALUES (?, ?, ?)",
        update,
        actorAccountId,
        now,
      );
      writeMeta(tx, "seeded", "1");
      writeMeta(tx, "schema_version", String(COLLAB_SCHEMA_VERSION));
      writeMeta(tx, "snapshot_dirty", "0");
      writeMeta(tx, "revision_dirty", "0");
      Y.applyUpdate(doc, update, "collab-seed");
      return true;
    });
  }

  /**
   * Seeds `doc` from markdown AT MOST ONCE when the room has no persisted Yjs state and has not been seeded yet.
   * Persists the initial Yjs update to `collab_update_log` and marks `seeded = 1` atomically.
   */
  seedOnceFromMarkdown(
    doc: Y.Doc,
    markdown: string,
    now: number,
    actorAccountId: string | null = null,
    field: string = COLLAB_XML_FRAGMENT_NAME,
    maxBytes: number = COLLAB_MAX_STATE_BYTES,
  ): boolean {
    return this.seedOnce(doc, { markdown }, now, actorAccountId, maxBytes, field);
  }

  /** Appends an accepted Yjs update to SQLite log and records revision editor attribution atomically. */
  appendUpdate(input: {
    readonly update: Uint8Array;
    readonly actorAccountId: string | null;
    readonly actorName?: string | null | undefined;
    readonly now: number;
    readonly schemaVersion?: number | undefined;
    readonly finishTaskEdit?: boolean;
    readonly descriptionConversion?: {
      readonly operationId: string;
      readonly receipt: DescriptionConversionReceipt;
    };
  }): { readonly seq: number } {
    this.ensureMigrated();
    return this.store.transaction((tx) => {
      tx.run(
        "INSERT INTO collab_update_log (update_blob, actor_account_id, created_at) VALUES (?, ?, ?)",
        input.update,
        input.actorAccountId,
        input.now,
      );
      if (input.finishTaskEdit) this.taskEdits.clear(tx);
      if (input.descriptionConversion) {
        const { operationId, receipt } = input.descriptionConversion;
        writeDescriptionConversionReceipt(tx, operationId, receipt);
      }
      const maxRaw = tx.get("SELECT MAX(seq) AS max_seq FROM collab_update_log");
      const seq = (maxRaw ? parseMaxSeqRow(maxRaw).max_seq : null) ?? 1;

      const editors = parseEditorsJson(readMeta(tx, "revision_editors_json"));
      const editorNames = parseEditorNamesJson(readMeta(tx, "revision_editor_names_json"));
      if (input.actorAccountId) {
        if (!editors.includes(input.actorAccountId)) {
          editors.push(input.actorAccountId);
        }
        const trimmedName = input.actorName?.trim();
        if (trimmedName) {
          editorNames[input.actorAccountId] = trimmedName;
        }
      }

      writeMeta(tx, "seeded", "1");
      if (input.schemaVersion !== undefined) {
        const existingVersion = parseOptionalInt(readMeta(tx, "schema_version")) ?? 0;
        if (existingVersion < input.schemaVersion) {
          writeMeta(tx, "schema_version", String(input.schemaVersion));
        }
      }
      writeMeta(tx, "snapshot_dirty", "1");
      if (!readMeta(tx, "revision_started_at"))
        writeMeta(tx, "revision_started_at", String(input.now));
      writeMeta(tx, "revision_dirty", "1");
      writeMeta(tx, "compaction_dirty", "1");
      writeMeta(tx, "revision_last_edit_at", String(input.now));
      if (input.actorAccountId) {
        writeMeta(tx, "last_editor_account_id", input.actorAccountId);
      }
      writeMeta(tx, "last_activity_at", String(input.now));
      writeMeta(tx, "revision_editors_json", JSON.stringify(editors));
      writeMeta(tx, "revision_editor_names_json", JSON.stringify(editorNames));

      return { seq };
    });
  }

  /** Compacts `collab_update_log` into `collab_snapshot` and trims compacted log rows atomically. */
  compact(doc: Y.Doc, now: number): { readonly compactedSeq: number; readonly stateBytes: number } {
    this.ensureMigrated();
    const state = Y.encodeStateAsUpdate(doc);
    return this.store.transaction((tx) => {
      const snapRaw = tx.get("SELECT state, compacted_seq FROM collab_snapshot WHERE id = 1");
      const prevCompactedSeq = snapRaw ? parseSnapshotRow(snapRaw).compacted_seq : 0;
      const maxRaw = tx.get("SELECT MAX(seq) AS max_seq FROM collab_update_log");
      const logMaxSeq = (maxRaw ? parseMaxSeqRow(maxRaw).max_seq : null) ?? 0;
      const compactedSeq = Math.max(prevCompactedSeq, logMaxSeq);

      tx.run(
        `INSERT INTO collab_snapshot (id, state, compacted_seq, updated_at)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           state = excluded.state,
           compacted_seq = excluded.compacted_seq,
           updated_at = excluded.updated_at`,
        state,
        compactedSeq,
        now,
      );
      if (compactedSeq > 0) {
        tx.run("DELETE FROM collab_update_log WHERE seq <= ?", compactedSeq);
      }
      writeMeta(tx, "state_bytes", String(state.byteLength));
      return { compactedSeq, stateBytes: state.byteLength };
    });
  }

  /** Returns the current room generation stored in `collab_meta` (defaults to 1). */
  getGeneration(): number {
    this.ensureMigrated();
    return this.store.transaction((tx) => readGenerationMeta(tx));
  }

  /**
   * Atomically replaces persisted Yjs state with a flattened new-generation snapshot, clears the
   * update log, increments `generation`, and records compaction metrics in `collab_meta`.
   */
  commitGenerationCompaction(input: {
    readonly flattenedState: Uint8Array;
    readonly nextGeneration: number;
    readonly beforeBytes: number;
    readonly afterBytes: number;
    readonly now: number;
  }): { readonly generation: number; readonly stateBytes: number } {
    this.ensureMigrated();
    return this.store.transaction((tx) => commitGenerationCompactionTx(tx, input));
  }

  /** Marks compaction as checked/clean when flattening would not reduce state size. */
  markCompactionClean(stateBytes: number): void {
    this.ensureMigrated();
    this.store.transaction((tx) => {
      writeMeta(tx, "compaction_dirty", "0");
      writeMeta(tx, "state_bytes", String(stateBytes));
    });
  }

  /** Reads observable room generation, state size, and compaction stats. */
  readStats(
    doc: Y.Doc,
    options?: {
      readonly maxStateBytes?: number | undefined;
      readonly compactionThresholdBytes?: number | undefined;
      readonly openConnections?: number | undefined;
    },
  ): CollabRoomStats {
    this.ensureMigrated();
    return this.store.transaction((tx) => readRoomStatsTx(tx, doc, options));
  }

  readPendingState(): CollabRevisionPendingState {
    this.ensureMigrated();
    return this.store.transaction((tx) => ({
      startedAt: parseOptionalInt(readMeta(tx, "revision_started_at")),
      dirty: readMeta(tx, "revision_dirty") === "1",
      snapshotDirty: readMeta(tx, "snapshot_dirty") === "1",
      compactionDirty: readMeta(tx, "compaction_dirty") === "1",
      editors: parseEditorsJson(readMeta(tx, "revision_editors_json")),
      editorNames: parseEditorNamesJson(readMeta(tx, "revision_editor_names_json")),
      lastEditAt: parseOptionalInt(readMeta(tx, "revision_last_edit_at")),
      lastEditorAccountId: readMeta(tx, "last_editor_account_id") ?? null,
      lastActivityAt:
        parseOptionalInt(readMeta(tx, "last_activity_at")) ??
        parseOptionalInt(readMeta(tx, "revision_last_edit_at")),
    }));
  }

  markSnapshotFlushed(now: number): void {
    this.ensureMigrated();
    this.store.transaction((tx) => {
      writeMeta(tx, "snapshot_dirty", "0");
      writeMeta(tx, "last_snapshot_at", String(now));
    });
  }

  /** Atomically clears pending revision state and returns editors if a revision was dirty. */
  consumePendingRevision(now: number): {
    readonly editors: readonly string[];
    readonly editorNames: Readonly<Record<string, string>>;
  } | null {
    this.ensureMigrated();
    return this.store.transaction((tx) => {
      if (readMeta(tx, "revision_dirty") !== "1") return null;
      const editors = parseEditorsJson(readMeta(tx, "revision_editors_json"));
      const editorNames = parseEditorNamesJson(readMeta(tx, "revision_editor_names_json"));
      writeMeta(tx, "revision_dirty", "0");
      writeMeta(tx, "revision_editors_json", "[]");
      writeMeta(tx, "revision_editor_names_json", "{}");
      tx.run("DELETE FROM collab_meta WHERE key='revision_started_at'");
      writeMeta(tx, "last_revision_closed_at", String(now));
      return { editors, editorNames };
    });
  }

  revisionStartProcessed(): boolean {
    return readMeta(this.store, "revision_start_processed") === "1";
  }

  markRevisionStartProcessed(): void {
    writeMeta(this.store, "revision_start_processed", "1");
  }

  hasPersistedData(): boolean {
    this.ensureMigrated();
    const snap = this.store.get("SELECT id FROM collab_snapshot WHERE id = 1");
    if (snap) return true;
    const log = this.store.get("SELECT seq FROM collab_update_log LIMIT 1");
    return log !== undefined;
  }
}

export * from "./attachment-ref-store.ts";

export {
  CollabRevisionStore,
  type CollabBlobStoragePort,
  type CollabRevisionStoreOptions,
} from "./revision-store.ts";

export * from "./server-updates.ts";
export { COLLAB_REVISIONS_MIGRATIONS, COLLAB_ROOM_DO_MIGRATIONS } from "./server-schema.ts";
