// SQLite migrations, row schemas, and value helpers shared by collab storage and revision stores.
import type { NamespaceMigrationSet, SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import type { DescriptionConversionReceipt } from "./room-description-conversion-storage.ts";

/** Forward-only SQLite migrations owned by each `CollabRoom` Durable Object (`collab_` prefix). */
export const COLLAB_ROOM_DO_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "collab-room",
  prefix: "collab_",
  migrations: [
    {
      version: 1,
      name: "create_collab_room_storage",
      sql: `
        CREATE TABLE collab_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE collab_snapshot (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          state BLOB NOT NULL,
          compacted_seq INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE collab_update_log (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          update_blob BLOB NOT NULL,
          actor_account_id TEXT,
          created_at INTEGER NOT NULL
        );
      `,
    },
    {
      version: 2,
      name: "record_task_description_conversion_phases",
      sql: `
        CREATE TABLE collab_description_conversions (
          operation_id TEXT PRIMARY KEY,
          phase TEXT NOT NULL,
          receipt_json TEXT NOT NULL
        );
        CREATE UNIQUE INDEX collab_single_prepared_description_undo_idx
          ON collab_description_conversions (phase) WHERE phase = 'prepared';
      `,
    },
    {
      version: 3,
      name: "initialize_open_revision_clock",
      sql: `
        INSERT INTO collab_meta(key,value)
        SELECT 'revision_started_at',value FROM collab_meta WHERE key='revision_last_edit_at'
          AND EXISTS(SELECT 1 FROM collab_meta WHERE key='revision_dirty' AND value='1');
      `,
    },
  ],
};

/** Forward-only SQLite migrations for Document revisions stored inside `WorkspaceStore` (`collab_` prefix). */
export const COLLAB_REVISIONS_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "collab-revisions",
  prefix: "collab_",
  migrations: [
    {
      version: 1,
      name: "create_collab_revisions",
      sql: `
        CREATE TABLE collab_revisions (
          id TEXT PRIMARY KEY,
          room_id TEXT NOT NULL,
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          revision_number INTEGER NOT NULL,
          markdown TEXT,
          r2_key TEXT,
          byte_length INTEGER NOT NULL,
          editor_account_ids_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX collab_revisions_room_idx ON collab_revisions (room_id, revision_number DESC);
        CREATE INDEX collab_revisions_entity_idx ON collab_revisions (entity_type, entity_id);
      `,
    },
    {
      version: 2,
      name: "add_collab_revision_editor_names",
      sql: `
        ALTER TABLE collab_revisions ADD COLUMN editor_names_json TEXT NOT NULL DEFAULT '{}';
      `,
    },
    {
      version: 3,
      name: "create_collab_attachment_refs",
      sql: `
        CREATE TABLE collab_attachment_refs (
          attachment_id TEXT PRIMARY KEY,
          r2_key TEXT NOT NULL,
          uploaded_at INTEGER NOT NULL,
          unreferenced_since INTEGER
        );

        CREATE TABLE collab_attachment_entity_refs (
          entity_type TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          attachment_id TEXT NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (entity_type, entity_id, attachment_id)
        );

        CREATE INDEX collab_attachment_refs_unreferenced_idx
          ON collab_attachment_refs (unreferenced_since)
          WHERE unreferenced_since IS NOT NULL;
        CREATE INDEX collab_attachment_entity_refs_attachment_idx
          ON collab_attachment_entity_refs (attachment_id);
      `,
    },
    {
      version: 4,
      name: "store_json_revisions",
      sql: `
        CREATE TABLE collab_revision_deletions (
          r2_key TEXT PRIMARY KEY, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL
        );
        INSERT INTO collab_revision_deletions (r2_key,entity_type,entity_id)
          SELECT r2_key,entity_type,entity_id FROM collab_revisions WHERE r2_key IS NOT NULL;
        DROP TABLE collab_revisions;
        CREATE TABLE collab_revisions (
          id TEXT PRIMARY KEY, room_id TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
          revision_number INTEGER NOT NULL, schema_version INTEGER NOT NULL,
          body_json TEXT, r2_key TEXT, title TEXT, byte_length INTEGER NOT NULL,
          editors_json TEXT NOT NULL, cause TEXT NOT NULL CHECK(cause IN ('start','edit','restore')),
          restored_from_id TEXT, name TEXT, changes_json TEXT, created_at INTEGER NOT NULL,
          CHECK((body_json IS NULL) <> (r2_key IS NULL)),
          CHECK((cause='restore') = (restored_from_id IS NOT NULL))
        );
        CREATE UNIQUE INDEX collab_revisions_room_idx ON collab_revisions(room_id,revision_number DESC);
        CREATE INDEX collab_revisions_entity_idx ON collab_revisions(entity_type,entity_id);
      `,
    },
    {
      version: 5,
      name: "retain_restore_source_time",
      sql: `
        ALTER TABLE collab_revisions ADD COLUMN restored_from_created_at INTEGER;
        UPDATE collab_revisions AS r SET restored_from_created_at = (
          SELECT created_at FROM collab_revisions WHERE id = r.restored_from_id AND room_id = r.room_id
        ) WHERE r.cause = 'restore';
      `,
    },
    {
      version: 6,
      name: "index_daily_revision_retention",
      sql: `
        ALTER TABLE collab_revisions ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0;
        UPDATE collab_revisions SET superseded=1 WHERE (room_id,revision_number) NOT IN (
          SELECT room_id,MAX(revision_number) FROM collab_revisions GROUP BY room_id,created_at/86400000
        );
        CREATE UNIQUE INDEX collab_revision_day_end ON collab_revisions(room_id,created_at/86400000)
          WHERE superseded=0;
        CREATE INDEX collab_revision_expiry ON collab_revisions(created_at)
          WHERE superseded=1 AND name IS NULL AND cause!='restore';
      `,
    },
  ],
};

export function toUint8Array(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  throw new Error("Expected SQLite BLOB as Uint8Array or ArrayBuffer.");
}

const metaValueRowSchema = z.object({ value: z.string() });
const snapshotRowSchema = z.object({
  state: z.unknown(),
  compacted_seq: z.number().int().nonnegative(),
});
const updateLogRowSchema = z.object({
  seq: z.number().int().positive(),
  update_blob: z.unknown(),
});
const maxSeqRowSchema = z.object({
  max_seq: z.number().int().nullable(),
});
const stringArraySchema = z.array(z.string());
const editorNamesRecordSchema = z.record(z.string(), z.string());

export interface SnapshotRow {
  readonly state: unknown;
  readonly compacted_seq: number;
}

export interface UpdateLogRow {
  readonly seq: number;
  readonly update_blob: unknown;
}

export interface MaxSeqRow {
  readonly max_seq: number | null;
}

export function parseSnapshotRow(raw: unknown): SnapshotRow {
  return snapshotRowSchema.parse(raw);
}

export function parseUpdateLogRow(raw: unknown): UpdateLogRow {
  return updateLogRowSchema.parse(raw);
}

export function parseMaxSeqRow(raw: unknown): MaxSeqRow {
  return maxSeqRowSchema.parse(raw);
}

export function readMeta(tx: SqliteExecutor, key: string): string | undefined {
  const row = tx.get("SELECT value FROM collab_meta WHERE key = ?", key);
  if (!row) return undefined;
  return metaValueRowSchema.parse(row).value;
}

export function writeMeta(tx: SqliteExecutor, key: string, value: string): void {
  tx.run(
    "INSERT INTO collab_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );
}

export function parseEditorsJson(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = stringArraySchema.safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export function parseEditorNamesJson(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = editorNamesRecordSchema.safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export function parseOptionalInt(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : null;
}

export interface LoadedCollabState {
  readonly hasPersistedState: boolean;
  readonly seeded: boolean;
  readonly schemaVersion: number;
  readonly generation: number;
  readonly latestSeq: number;
  readonly revisionDirty: boolean;
  readonly snapshotDirty: boolean;
  readonly compactionDirty: boolean;
  readonly stateBytes: number;
  readonly revisionEditors: readonly string[];
  readonly revisionEditorNames: Readonly<Record<string, string>>;
  readonly lastEditAt: number | null;
}

export interface CollabSchemaMigrationResult {
  readonly migrated: boolean;
  readonly backfilled: boolean;
}

export interface CollabRevisionPendingState {
  readonly source:
    | {
        readonly cause: "restore";
        readonly restoredFromId: string;
        readonly restoredFromCreatedAt: number;
      }
    | {
        readonly cause: "edit";
        readonly restoredFromId: null;
        readonly restoredFromCreatedAt: null;
      };
  readonly startedAt: number | null;
  readonly dirty: boolean;
  readonly snapshotDirty: boolean;
  readonly compactionDirty: boolean;
  readonly editors: readonly string[];
  readonly editorNames: Readonly<Record<string, string>>;
  readonly lastEditAt: number | null;
  readonly lastEditorAccountId: string | null;
  readonly lastActivityAt: number | null;
}

export function writePendingSource(
  tx: SqliteExecutor,
  restore: { readonly id: string; readonly createdAt: number } | undefined,
): void {
  // A subsequent peer edit makes the pending content a new edit, not a pure restore.
  if (restore) {
    writeMeta(tx, "revision_source_id", restore.id);
    writeMeta(tx, "revision_source_created_at", String(restore.createdAt));
  } else {
    tx.run(
      "DELETE FROM collab_meta WHERE key IN ('revision_source_id', 'revision_source_created_at')",
    );
  }
}

export function readPendingRevision(tx: SqliteExecutor): CollabRevisionPendingState {
  const id = readMeta(tx, "revision_source_id");
  const createdAt = parseOptionalInt(readMeta(tx, "revision_source_created_at"));
  return {
    source:
      id && createdAt !== null
        ? { cause: "restore", restoredFromId: id, restoredFromCreatedAt: createdAt }
        : { cause: "edit", restoredFromId: null, restoredFromCreatedAt: null },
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
  };
}

export interface CollabUpdateInput {
  readonly update: Uint8Array;
  readonly actorAccountId: string | null;
  readonly actorName?: string | null | undefined;
  readonly now: number;
  readonly schemaVersion?: number | undefined;
  readonly reapply?: { requestId: string; draftDigest: string };
  readonly finishTaskEdit?: boolean;
  readonly restore?: { readonly id: string; readonly createdAt: number };
  readonly descriptionConversion?: {
    readonly operationId: string;
    readonly receipt: DescriptionConversionReceipt;
  };
}
