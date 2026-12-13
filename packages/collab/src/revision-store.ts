import { z } from "zod";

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

function parseEditorsJson(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = z.array(z.string()).safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function parseEditorNamesJson(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = z.record(z.string(), z.string()).safeParse(JSON.parse(raw) as unknown);
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

// Description revision persistence inside WorkspaceStore SQLite with optional R2 overflow.
import { runNamespaceMigrations, type SqliteStore } from "@sigo/sqlite-store";

import {
  COLLAB_REVISION_R2_THRESHOLD_BYTES,
  collabRevisionR2Key,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
} from "./schema.ts";
import { COLLAB_REVISIONS_MIGRATIONS } from "./server-schema.ts";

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

export {
  yDocToMarkdown,
  checkMergedUpdateSize,
  buildReplaceDocumentUpdate,
} from "./server-updates.ts";
export type { MergedSizeCheckResult, ReplaceDocumentUpdateResult } from "./server-updates.ts";
export { COLLAB_REVISIONS_MIGRATIONS, COLLAB_ROOM_DO_MIGRATIONS } from "./server-schema.ts";
