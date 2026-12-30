import { runNamespaceMigrations, type SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import { revisionChanges } from "./revision-update.ts";
import {
  COLLAB_SCHEMA_VERSION,
  COLLAB_REVISION_R2_THRESHOLD_BYTES,
  collabRevisionR2Key,
  collabRevisionSummarySchema,
  collabRevisionDetailSchema,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
  type CollabRevisionPage,
  type CollabRevisionInput,
} from "./schema.ts";
import { COLLAB_REVISIONS_MIGRATIONS } from "./server-schema.ts";

export interface CollabBlobStoragePort {
  put(key: string, value: string): Promise<void>;
  get(key: string): Promise<string | null>;
  delete(key: string, eligible?: () => boolean): Promise<void>;
}

export interface CollabRevisionStoreOptions {
  readonly blobStorage?: CollabBlobStoragePort | undefined;
  readonly r2ThresholdBytes?: number | undefined;
  readonly skipMigrations?: boolean | undefined;
}

interface RecordInput extends CollabRevisionInput {
  readonly id?: string | undefined;
  readonly workspaceId: string;
  readonly roomId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly now: number;
}

const columns = `id,room_id AS roomId,entity_type AS entityType,entity_id AS entityId,
 revision_number AS revisionNumber,schema_version AS schemaVersion,byte_length AS byteLength,
 editors_json,cause,restored_from_id AS restoredFromId,restored_from_created_at AS restoredFromCreatedAt,name,changes_json,created_at AS createdAt`;
const jsonRow = z.looseObject({ editors_json: z.string(), changes_json: z.string().nullable() });
const contentRow = z.object({
  body_json: z.string().nullable(),
  r2_key: z.string().nullable(),
  title: z.string().nullable(),
});
const dayMs = 86_400_000;
const batchSize = 32;
const revisionId = z.object({ id: z.string() });
const keyRow = z.object({ r2_key: z.string() });

function summary(raw: unknown): CollabRevisionSummary {
  const row = jsonRow.parse(raw);
  return collabRevisionSummarySchema.parse({
    ...row,
    editors: JSON.parse(row.editors_json),
    changes: row.changes_json ? JSON.parse(row.changes_json) : null,
  });
}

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

  private latest(roomId: string): CollabRevisionSummary | null {
    const row = this.store.get(
      `SELECT ${columns} FROM collab_revisions WHERE room_id=? ORDER BY revision_number DESC LIMIT 1`,
      roomId,
    );
    return row ? summary(row) : null;
  }

  async recordRevision(input: RecordInput): Promise<CollabRevisionSummary | null> {
    this.ensureMigrated(() => input.now);
    const last = this.latest(input.roomId);
    if (input.cause === "start" && last) return last;
    if (!last && (input.cause === "start" || (input.cause === "edit" && !input.title?.trim()))) {
      const blocks = input.body.content ?? [];
      if (
        !blocks.length ||
        blocks.every((node) => node.type === "paragraph" && !node.content?.length)
      )
        return null;
    }
    const prior = last ? await this.getRevision(last.id, input.roomId) : null;
    if (last && !prior) throw new Error("Cannot load previous revision.");
    const changes = prior ? revisionChanges(prior, input) : null;
    if (
      (input.cause === "edit" ||
        (last?.cause === "restore" && last.restoredFromId === input.restoredFromId)) &&
      changes &&
      !changes.added &&
      !changes.deleted &&
      !changes.modified &&
      !changes.moved &&
      !changes.titleChanged
    )
      return last;
    const body = JSON.stringify(input.body);
    const byteLength = new TextEncoder().encode(body).byteLength;
    const id = input.id ?? crypto.randomUUID();
    const r2Key =
      byteLength > this.r2ThresholdBytes ? collabRevisionR2Key(input.workspaceId, id) : null;
    const editors = [...new Set(input.editorAccountIds)].map((accountId) => ({
      kind: "member",
      accountId,
      name: input.editorNames?.[accountId]?.trim() || "Former member",
    }));
    const revision = collabRevisionSummarySchema.parse({
      ...input,
      id,
      byteLength,
      revisionNumber: (last?.revisionNumber ?? 0) + 1,
      schemaVersion: COLLAB_SCHEMA_VERSION,
      editors,
      changes,
      name: null,
      createdAt: input.now,
    });
    if (r2Key) {
      if (!this.blobStorage) throw new Error("Revision storage is unavailable.");
      await this.blobStorage.put(r2Key, body);
    }
    try {
      this.store.transaction((tx) => {
        if (this.latest(input.roomId)?.id !== last?.id)
          throw new Error("Revision changed during write.");
        tx.run(
          `UPDATE collab_revisions SET superseded=1
           WHERE room_id=? AND created_at/86400000=? AND superseded=0`,
          input.roomId,
          Math.floor(input.now / dayMs),
        );
        tx.run(
          `INSERT INTO collab_revisions(id,room_id,entity_type,entity_id,revision_number,schema_version,
       body_json,r2_key,title,byte_length,editors_json,cause,restored_from_id,restored_from_created_at,changes_json,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          id,
          input.roomId,
          input.entityType,
          input.entityId,
          revision.revisionNumber,
          COLLAB_SCHEMA_VERSION,
          r2Key ? null : body,
          r2Key,
          input.title,
          byteLength,
          JSON.stringify(editors),
          input.cause,
          input.restoredFromId,
          input.restoredFromCreatedAt,
          changes ? JSON.stringify(changes) : null,
          input.now,
        );
      });
    } catch (error) {
      if (r2Key)
        this.store.run(
          "INSERT OR IGNORE INTO collab_revision_deletions VALUES(?,?,?)",
          r2Key,
          input.entityType,
          input.entityId,
        );
      throw error;
    }
    return revision;
  }

  nameRevision(
    roomId: string,
    id: string | null,
    name: string | null,
  ): CollabRevisionSummary | null {
    this.ensureMigrated();
    const target = id ?? this.latest(roomId)?.id;
    if (!target) return null;
    const row = this.store.get(
      `UPDATE collab_revisions SET name=? WHERE room_id=? AND id=? RETURNING ${columns}`,
      name,
      roomId,
      target,
    );
    return row ? summary(row) : null;
  }

  listRevisions(roomId: string, before?: number): CollabRevisionPage {
    this.ensureMigrated();
    const rows = this.store.all(
      `SELECT ${columns} FROM collab_revisions WHERE room_id=? AND revision_number<? ORDER BY revision_number DESC LIMIT 51`,
      roomId,
      before ?? Number.MAX_SAFE_INTEGER,
    );
    const revisions = rows.slice(0, 50).map(summary);
    return {
      revisions,
      nextCursor: rows.length > 50 ? (revisions.at(-1)?.revisionNumber ?? null) : null,
    };
  }

  async getRevision(revisionId: string, roomId?: string): Promise<CollabRevisionDetail | null> {
    this.ensureMigrated();
    const raw = this.store.get(
      `SELECT ${columns},body_json,r2_key,title FROM collab_revisions WHERE id=? AND (? IS NULL OR room_id=?)`,
      revisionId,
      roomId ?? null,
      roomId ?? null,
    );
    if (!raw) return null;
    const row = contentRow.parse(raw);
    const body = row.r2_key ? await this.blobStorage?.get(row.r2_key) : row.body_json;
    if (!body) throw new Error("Revision body unavailable.");
    return collabRevisionDetailSchema.parse({
      ...summary(raw),
      title: row.title,
      body: JSON.parse(body),
    });
  }

  hasRevisionWork(): boolean {
    this.ensureMigrated();
    return Boolean(
      this.store.get("SELECT 1 FROM collab_revisions LIMIT 1") ||
      this.store.get("SELECT 1 FROM collab_revision_deletions LIMIT 1"),
    );
  }

  /** Drop one bounded batch. A true result requests another alarm soon. */
  async sweepRevisions(now: number): Promise<boolean> {
    this.ensureMigrated();
    const more = this.store.transaction((tx) => {
      const rows = tx.all(
        `SELECT id FROM collab_revisions
         WHERE superseded=1 AND name IS NULL AND cause!='restore' AND created_at<?
         ORDER BY created_at LIMIT ?`,
        now - 30 * dayMs,
        batchSize + 1,
      );
      for (const raw of rows.slice(0, batchSize)) {
        // Read fresh attribution so a chain of removals carries all editors forward.
        const id = revisionId.parse(raw).id;
        const removed = summary(tx.get(`SELECT ${columns} FROM collab_revisions WHERE id=?`, id));
        const next = summary(
          tx.get(
            `SELECT ${columns} FROM collab_revisions WHERE room_id=? AND revision_number>?
           ORDER BY revision_number LIMIT 1`,
            removed.roomId,
            removed.revisionNumber,
          ),
        );
        const editors = new Map(next.editors.map((editor) => [editor.accountId, editor]));
        for (const editor of removed.editors) {
          if (!editors.has(editor.accountId)) editors.set(editor.accountId, editor);
        }
        tx.run(
          "UPDATE collab_revisions SET editors_json=?,changes_json=NULL WHERE id=?",
          JSON.stringify([...editors.values()]),
          next.id,
        );
        tx.run(
          `INSERT OR IGNORE INTO collab_revision_deletions
                SELECT r2_key,entity_type,entity_id FROM collab_revisions WHERE id=? AND r2_key IS NOT NULL`,
          id,
        );
        tx.run("DELETE FROM collab_revisions WHERE id=?", id);
      }
      return rows.length > batchSize;
    });
    const keys = this.store.all(
      "SELECT r2_key FROM collab_revision_deletions LIMIT ?",
      batchSize + 1,
    );
    await this.deleteBodies(keys.slice(0, batchSize));
    return more || keys.length > batchSize;
  }

  async purgeEntityRevisions(entityType: string, entityId: string): Promise<void> {
    await this.purge(entityType, entityId);
  }

  async purgeAllRevisions(): Promise<void> {
    await this.purge(null, null);
  }

  private async purge(entityType: string | null, entityId: string | null): Promise<void> {
    this.ensureMigrated();
    const condition = "(? IS NULL OR (entity_type=? AND entity_id=?))";
    const params = [entityType, entityType, entityId];
    this.store.transaction((tx) => {
      tx.run(
        `INSERT OR IGNORE INTO collab_revision_deletions SELECT r2_key,entity_type,entity_id FROM collab_revisions WHERE r2_key IS NOT NULL AND ${condition}`,
        ...params,
      );
      tx.run(`DELETE FROM collab_revisions WHERE ${condition}`, ...params);
    });
    const rows = this.store.all(
      `SELECT r2_key FROM collab_revision_deletions WHERE ${condition}`,
      ...params,
    );
    await this.deleteBodies(rows);
  }

  private async deleteBodies(rows: readonly unknown[]): Promise<void> {
    for (const raw of rows) {
      if (!this.blobStorage) throw new Error("Revision cleanup requires blob storage.");
      const key = keyRow.parse(raw).r2_key;
      await this.blobStorage.delete(key);
      this.store.run("DELETE FROM collab_revision_deletions WHERE r2_key=?", key);
    }
  }
}
