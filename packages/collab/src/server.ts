import {
  runNamespaceMigrations,
  type NamespaceMigrationSet,
  type SqliteExecutor,
  type SqliteStore,
} from "@sigo/sqlite-store";
import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { toBase64UrlEncoded } from "lib0/buffer";
import * as Y from "yjs";
import { z } from "zod";

import {
  COLLAB_MAX_STATE_BYTES,
  COLLAB_REVISION_R2_THRESHOLD_BYTES,
  COLLAB_XML_FRAGMENT_NAME,
  collabRevisionR2Key,
  getCollabProseMirrorSchema,
  markdownToProseMirrorJson,
  proseMirrorJsonToMarkdown,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
} from "./schema.ts";

// Server-side SQLite durability engine for `CollabRoom` (update log + compacted snapshot + one-time markdown seeding)
// and Description revision persistence for `WorkspaceStore` (inline SQLite + R2 overflow) (ADR-0060).
// Kept free of `cloudflare:workers` so it runs identically in Node unit tests and Cloudflare Workers.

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
  ],
};

/** Forward-only SQLite migrations for Description revisions stored inside `WorkspaceStore` (`collab_` prefix). */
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
  ],
};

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
const revisionRowSchema = z.object({
  id: z.string(),
  room_id: z.string(),
  entity_type: z.string(),
  entity_id: z.string(),
  revision_number: z.number().int().positive(),
  markdown: z.string().nullable(),
  r2_key: z.string().nullable(),
  byte_length: z.number().int().nonnegative(),
  editor_account_ids_json: z.string(),
  editor_names_json: z.string().optional(),
  created_at: z.number().int(),
});
const r2KeyRowSchema = z.object({ r2_key: z.string().nullable() });
const maxRevRowSchema = z.object({ max_rev: z.number().int().nullable() });

function toUint8Array(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  throw new Error("Expected SQLite BLOB as Uint8Array or ArrayBuffer.");
}

function readMeta(tx: SqliteExecutor, key: string): string | undefined {
  const row = tx.get("SELECT value FROM collab_meta WHERE key = ?", key);
  if (!row) return undefined;
  return metaValueRowSchema.parse(row).value;
}

function writeMeta(tx: SqliteExecutor, key: string, value: string): void {
  tx.run(
    "INSERT INTO collab_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    key,
    value,
  );
}

function parseEditorsJson(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = stringArraySchema.safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function parseEditorNamesJson(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = editorNamesRecordSchema.safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

function parseOptionalInt(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : null;
}

/** Renders the shared XmlFragment of a live `Y.Doc` to canonical markdown. */
export function yDocToMarkdown(doc: Y.Doc, field: string = COLLAB_XML_FRAGMENT_NAME): string {
  const fragment = doc.getXmlFragment(field);
  if (fragment.length === 0) return "";
  const json = yXmlFragmentToProsemirrorJSON(fragment) as JSONContent;
  return proseMirrorJsonToMarkdown(json);
}

export interface MergedSizeCheckResult {
  readonly allowed: boolean;
  readonly mergedBytes: number;
}

/**
 * Checks whether applying `incomingUpdate` to `doc` keeps the full encoded Yjs state within `maxBytes`,
 * without mutating `doc`.
 */
export function checkMergedUpdateSize(
  doc: Y.Doc,
  incomingUpdate: Uint8Array,
  maxBytes: number = COLLAB_MAX_STATE_BYTES,
): MergedSizeCheckResult {
  const currentState = Y.encodeStateAsUpdate(doc);
  const scratch = new Y.Doc();
  try {
    if (currentState.byteLength > 0) {
      Y.applyUpdate(scratch, currentState);
    }
    if (incomingUpdate.byteLength > 0) {
      Y.applyUpdate(scratch, incomingUpdate);
    }
    const mergedBytes = Y.encodeStateAsUpdate(scratch).byteLength;
    return {
      allowed: mergedBytes <= maxBytes,
      mergedBytes,
    };
  } finally {
    scratch.destroy();
  }
}

export interface ReplaceDocumentUpdateResult {
  readonly update: Uint8Array;
  readonly mergedBytes: number;
}

/**
 * Builds a single forward Yjs update that replaces the live document's rich-text fragment with `markdown`
 * without rewriting Yjs history, and returns the exact resulting merged byte size.
 */
export function buildReplaceDocumentUpdate(
  doc: Y.Doc,
  markdown: string,
  field: string = COLLAB_XML_FRAGMENT_NAME,
): ReplaceDocumentUpdateResult {
  const currentState = Y.encodeStateAsUpdate(doc);
  const scratch = new Y.Doc();
  try {
    if (currentState.byteLength > 0) {
      Y.applyUpdate(scratch, currentState);
    }
    const beforeVector = Y.encodeStateVector(scratch);
    const schema = getCollabProseMirrorSchema();
    scratch.transact(() => {
      const fragment = scratch.getXmlFragment(field);
      if (fragment.length > 0) {
        fragment.delete(0, fragment.length);
      }
      if (markdown.trim().length > 0) {
        const json = markdownToProseMirrorJson(markdown);
        prosemirrorJSONToYXmlFragment(schema, json, fragment);
      }
    });
    const update = Y.encodeStateAsUpdate(scratch, beforeVector);
    const mergedBytes = Y.encodeStateAsUpdate(scratch).byteLength;
    return { update, mergedBytes };
  } finally {
    scratch.destroy();
  }
}

export interface LoadedCollabState {
  readonly hasPersistedState: boolean;
  readonly seeded: boolean;
  readonly latestSeq: number;
  readonly revisionDirty: boolean;
  readonly snapshotDirty: boolean;
  readonly revisionEditors: readonly string[];
  readonly revisionEditorNames: Readonly<Record<string, string>>;
  readonly lastEditAt: number | null;
}

export interface CollabRevisionPendingState {
  readonly dirty: boolean;
  readonly snapshotDirty: boolean;
  readonly editors: readonly string[];
  readonly editorNames: Readonly<Record<string, string>>;
  readonly lastEditAt: number | null;
}

/**
 * Durable SQLite storage for a single `CollabRoom`:
 * - Every accepted Yjs update is appended to `collab_update_log` BEFORE broadcast.
 * - `compact()` folds the log into `collab_snapshot` and trims compacted log rows atomically.
 * - `loadIntoDoc()` replays snapshot + log tail on every DO wake so eviction/restart loses zero edits.
 * - `seedOnceFromMarkdown()` seeds from markdown at most once when empty.
 */
export class CollabRoomStorage {
  private readonly store: SqliteStore;
  private migrated = false;

  constructor(store: SqliteStore) {
    this.store = store;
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
        const snap = snapshotRowSchema.parse(snapRaw);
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
        const row = updateLogRowSchema.parse(raw);
        const bytes = toUint8Array(row.update_blob);
        if (bytes.byteLength > 0) {
          Y.applyUpdate(doc, bytes, "collab-storage-load");
        }
        latestSeq = row.seq;
        hasPersistedState = true;
      }

      const seeded = readMeta(tx, "seeded") === "1";
      const revisionDirty = readMeta(tx, "revision_dirty") === "1";
      const snapshotDirty = readMeta(tx, "snapshot_dirty") === "1";
      const revisionEditors = parseEditorsJson(readMeta(tx, "revision_editors_json"));
      const revisionEditorNames = parseEditorNamesJson(readMeta(tx, "revision_editor_names_json"));
      const lastEditAt = parseOptionalInt(readMeta(tx, "revision_last_edit_at"));

      return {
        hasPersistedState,
        seeded,
        latestSeq,
        revisionDirty,
        snapshotDirty,
        revisionEditors,
        revisionEditorNames,
        lastEditAt,
      };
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
  ): boolean {
    this.ensureMigrated();
    if (markdown.trim().length === 0) return false;

    return this.store.transaction((tx) => {
      if (readMeta(tx, "seeded") === "1") return false;
      const snapExists = tx.get("SELECT id FROM collab_snapshot WHERE id = 1");
      if (snapExists) return false;
      const logExists = tx.get("SELECT seq FROM collab_update_log LIMIT 1");
      if (logExists) return false;

      const schema = getCollabProseMirrorSchema();
      const json = markdownToProseMirrorJson(markdown);
      const beforeVector = Y.encodeStateVector(doc);
      doc.transact(() => {
        const fragment = doc.getXmlFragment(field);
        if (fragment.length === 0) {
          prosemirrorJSONToYXmlFragment(schema, json, fragment);
        }
      }, "collab-seed");
      const update = Y.encodeStateAsUpdate(doc, beforeVector);

      tx.run(
        "INSERT INTO collab_update_log (update_blob, actor_account_id, created_at) VALUES (?, ?, ?)",
        update,
        actorAccountId,
        now,
      );
      writeMeta(tx, "seeded", "1");
      writeMeta(tx, "snapshot_dirty", "0");
      writeMeta(tx, "revision_dirty", "0");
      return true;
    });
  }

  /** Appends an accepted Yjs update to SQLite log and records revision editor attribution atomically. */
  appendUpdate(input: {
    readonly update: Uint8Array;
    readonly actorAccountId: string | null;
    readonly actorName?: string | null | undefined;
    readonly now: number;
  }): { readonly seq: number } {
    this.ensureMigrated();
    return this.store.transaction((tx) => {
      tx.run(
        "INSERT INTO collab_update_log (update_blob, actor_account_id, created_at) VALUES (?, ?, ?)",
        input.update,
        input.actorAccountId,
        input.now,
      );
      const maxRaw = tx.get("SELECT MAX(seq) AS max_seq FROM collab_update_log");
      const seq = (maxRaw ? maxSeqRowSchema.parse(maxRaw).max_seq : null) ?? 1;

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
      writeMeta(tx, "snapshot_dirty", "1");
      writeMeta(tx, "revision_dirty", "1");
      writeMeta(tx, "revision_last_edit_at", String(input.now));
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
      const prevCompactedSeq = snapRaw ? snapshotRowSchema.parse(snapRaw).compacted_seq : 0;
      const maxRaw = tx.get("SELECT MAX(seq) AS max_seq FROM collab_update_log");
      const logMaxSeq = (maxRaw ? maxSeqRowSchema.parse(maxRaw).max_seq : null) ?? 0;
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
      return { compactedSeq, stateBytes: state.byteLength };
    });
  }

  readPendingState(): CollabRevisionPendingState {
    this.ensureMigrated();
    return this.store.transaction((tx) => ({
      dirty: readMeta(tx, "revision_dirty") === "1",
      snapshotDirty: readMeta(tx, "snapshot_dirty") === "1",
      editors: parseEditorsJson(readMeta(tx, "revision_editors_json")),
      editorNames: parseEditorNamesJson(readMeta(tx, "revision_editor_names_json")),
      lastEditAt: parseOptionalInt(readMeta(tx, "revision_last_edit_at")),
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
      writeMeta(tx, "last_revision_closed_at", String(now));
      return { editors, editorNames };
    });
  }

  hasPersistedData(): boolean {
    this.ensureMigrated();
    const snap = this.store.get("SELECT id FROM collab_snapshot WHERE id = 1");
    if (snap) return true;
    const log = this.store.get("SELECT seq FROM collab_update_log LIMIT 1");
    return log !== undefined;
  }
}

/** Narrow R2/blob storage port for offloading large Description revision bodies. */
export interface CollabBlobStoragePort {
  put(key: string, value: string): Promise<void>;
  get(key: string): Promise<string | null>;
  delete(key: string): Promise<void>;
}

export interface CollabRevisionStoreOptions {
  readonly blobStorage?: CollabBlobStoragePort | undefined;
  readonly r2ThresholdBytes?: number | undefined;
  /** Set true when hosted inside `WorkspaceStore`, which runs `COLLAB_REVISIONS_MIGRATIONS` itself. */
  readonly skipMigrations?: boolean | undefined;
}

/**
 * Manages Description revisions inside `WorkspaceStore` SQLite (`collab_revisions`),
 * offloading oversized revision bodies to R2 under `workspaces/<id>/revisions/<revId>.md`.
 */
export class CollabRevisionStore {
  private readonly store: SqliteStore;
  private readonly blobStorage: CollabBlobStoragePort | undefined;
  private readonly r2ThresholdBytes: number;
  private migrated = false;

  constructor(store: SqliteStore, options: CollabRevisionStoreOptions = {}) {
    this.store = store;
    this.blobStorage = options.blobStorage;
    this.r2ThresholdBytes = options.r2ThresholdBytes ?? COLLAB_REVISION_R2_THRESHOLD_BYTES;
    this.migrated = options.skipMigrations === true;
  }

  ensureMigrated(now: () => number = () => Date.now()): void {
    if (this.migrated) return;
    runNamespaceMigrations(this.store, [COLLAB_REVISIONS_MIGRATIONS], { now });
    this.migrated = true;
  }

  async recordRevision(input: {
    readonly id?: string | undefined;
    readonly workspaceId: string;
    readonly roomId: string;
    readonly entityType: string;
    readonly entityId: string;
    readonly markdown: string;
    readonly editorAccountIds: readonly string[];
    readonly editorNames?: Readonly<Record<string, string>> | undefined;
    readonly now: number;
  }): Promise<CollabRevisionSummary> {
    this.ensureMigrated(() => input.now);
    const id = input.id ?? crypto.randomUUID();
    const byteLength = new TextEncoder().encode(input.markdown).byteLength;
    const offloadToR2 = this.blobStorage !== undefined && byteLength > this.r2ThresholdBytes;
    const r2Key = offloadToR2 ? collabRevisionR2Key(input.workspaceId, id) : null;

    if (offloadToR2 && r2Key && this.blobStorage) {
      await this.blobStorage.put(r2Key, input.markdown);
    }

    const dedupedEditors = [...new Set(input.editorAccountIds)];
    const sanitizedNames: Record<string, string> = {};
    if (input.editorNames) {
      for (const accountId of dedupedEditors) {
        const name = input.editorNames[accountId]?.trim();
        if (name) sanitizedNames[accountId] = name;
      }
    }
    const revisionNumber = this.store.transaction((tx) => {
      const maxRow = tx.get(
        "SELECT MAX(revision_number) AS max_rev FROM collab_revisions WHERE room_id = ?",
        input.roomId,
      );
      const nextRev = ((maxRow ? maxRevRowSchema.parse(maxRow).max_rev : null) ?? 0) + 1;
      tx.run(
        `INSERT INTO collab_revisions (
          id, room_id, entity_type, entity_id, revision_number,
          markdown, r2_key, byte_length, editor_account_ids_json, editor_names_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.roomId,
        input.entityType,
        input.entityId,
        nextRev,
        offloadToR2 ? null : input.markdown,
        r2Key,
        byteLength,
        JSON.stringify(dedupedEditors),
        JSON.stringify(sanitizedNames),
        input.now,
      );
      return nextRev;
    });

    return {
      id,
      roomId: input.roomId,
      entityType: input.entityType,
      entityId: input.entityId,
      revisionNumber,
      byteLength,
      editorAccountIds: dedupedEditors,
      ...(Object.keys(sanitizedNames).length > 0 && { editorNames: sanitizedNames }),
      createdAt: input.now,
    };
  }

  listRevisions(roomId: string, limit = 100): CollabRevisionSummary[] {
    this.ensureMigrated();
    const rows = this.store.all(
      `SELECT id, room_id, entity_type, entity_id, revision_number,
              markdown, r2_key, byte_length, editor_account_ids_json, editor_names_json, created_at
       FROM collab_revisions
       WHERE room_id = ?
       ORDER BY revision_number DESC
       LIMIT ?`,
      roomId,
      limit,
    );
    return rows.map((raw) => {
      const row = revisionRowSchema.parse(raw);
      const editorNames = parseEditorNamesJson(row.editor_names_json);
      const summary: CollabRevisionSummary =
        Object.keys(editorNames).length > 0
          ? {
              id: row.id,
              roomId: row.room_id,
              entityType: row.entity_type,
              entityId: row.entity_id,
              revisionNumber: row.revision_number,
              byteLength: row.byte_length,
              editorAccountIds: parseEditorsJson(row.editor_account_ids_json),
              editorNames,
              createdAt: row.created_at,
            }
          : {
              id: row.id,
              roomId: row.room_id,
              entityType: row.entity_type,
              entityId: row.entity_id,
              revisionNumber: row.revision_number,
              byteLength: row.byte_length,
              editorAccountIds: parseEditorsJson(row.editor_account_ids_json),
              createdAt: row.created_at,
            };
      return summary;
    });
  }

  async getRevision(revisionId: string, roomId?: string): Promise<CollabRevisionDetail | null> {
    this.ensureMigrated();
    const raw =
      roomId !== undefined
        ? this.store.get(
            `SELECT id, room_id, entity_type, entity_id, revision_number,
                    markdown, r2_key, byte_length, editor_account_ids_json, editor_names_json, created_at
             FROM collab_revisions
             WHERE id = ? AND room_id = ?`,
            revisionId,
            roomId,
          )
        : this.store.get(
            `SELECT id, room_id, entity_type, entity_id, revision_number,
                    markdown, r2_key, byte_length, editor_account_ids_json, editor_names_json, created_at
             FROM collab_revisions
             WHERE id = ?`,
            revisionId,
          );
    if (!raw) return null;
    const row = revisionRowSchema.parse(raw);

    let markdown = row.markdown ?? "";
    if (row.r2_key !== null) {
      if (!this.blobStorage) {
        throw new Error(`Revision ${row.id} is stored in R2 (${row.r2_key}) without blobStorage.`);
      }
      const loaded = await this.blobStorage.get(row.r2_key);
      if (loaded === null) return null;
      markdown = loaded;
    }

    const editorNames = parseEditorNamesJson(row.editor_names_json);
    return {
      id: row.id,
      roomId: row.room_id,
      entityType: row.entity_type,
      entityId: row.entity_id,
      revisionNumber: row.revision_number,
      byteLength: row.byte_length,
      editorAccountIds: parseEditorsJson(row.editor_account_ids_json),
      ...(Object.keys(editorNames).length > 0 && { editorNames }),
      createdAt: row.created_at,
      markdown,
    };
  }

  async purgeEntityRevisions(entityType: string, entityId: string): Promise<void> {
    this.ensureMigrated();
    const rows = this.store.all(
      "SELECT r2_key FROM collab_revisions WHERE entity_type = ? AND entity_id = ?",
      entityType,
      entityId,
    );
    const keys: string[] = [];
    for (const raw of rows) {
      const parsed = r2KeyRowSchema.parse(raw);
      if (parsed.r2_key) keys.push(parsed.r2_key);
    }
    if (this.blobStorage) {
      const storage = this.blobStorage;
      await Promise.all(keys.map((key) => storage.delete(key)));
    }
    this.store.run(
      "DELETE FROM collab_revisions WHERE entity_type = ? AND entity_id = ?",
      entityType,
      entityId,
    );
  }

  async purgeAllRevisions(): Promise<void> {
    this.ensureMigrated();
    const rows = this.store.all("SELECT r2_key FROM collab_revisions WHERE r2_key IS NOT NULL");
    const keys: string[] = [];
    for (const raw of rows) {
      const parsed = r2KeyRowSchema.parse(raw);
      if (parsed.r2_key) keys.push(parsed.r2_key);
    }
    this.store.run("DELETE FROM collab_revisions");
    if (this.blobStorage) {
      await Promise.all(keys.map((key) => this.blobStorage!.delete(key)));
    }
  }
}
