import { runNamespaceMigrations, type SqliteExecutor, type SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import type { CollabBlobStoragePort } from "./revision-store.ts";
import {
  COLLAB_ATTACHMENT_RETENTION_MS,
  COLLAB_ATTACHMENT_UPLOAD_GRACE_MS,
  extractWorkspaceAttachmentIds,
} from "./schema.ts";
import { COLLAB_REVISIONS_MIGRATIONS } from "./server-schema.ts";

// Attachment registry (`collab_attachment_refs`) and weekly 30-day mark-and-sweep inside
// `WorkspaceStore` SQLite (ADR-0069, SIGO-794).

export interface CollabAttachmentRefRecord {
  readonly attachmentId: string;
  readonly r2Key: string;
  readonly uploadedAt: number;
  readonly unreferencedSince: number | null;
}

export interface CollabAttachmentSweepResult {
  readonly checked: number;
  readonly markedUnreferenced: number;
  readonly clearedUnreferenced: number;
  readonly purgedIds: readonly string[];
}

export interface CollabAttachmentRefStoreOptions {
  readonly blobStorage?: CollabBlobStoragePort | undefined;
  /** Set true when hosted inside `WorkspaceStore`, which runs `COLLAB_REVISIONS_MIGRATIONS` itself. */
  readonly skipMigrations?: boolean | undefined;
}

const attachmentRefRowSchema = z.object({
  attachment_id: z.string(),
  r2_key: z.string(),
  uploaded_at: z.number().int(),
  unreferenced_since: z.number().int().nullable(),
});
const attachmentIdRowSchema = z.object({ attachment_id: z.string() });
const tableNameRowSchema = z.object({ name: z.string() });
const markdownRowSchema = z.object({ markdown: z.string().nullable() });
const r2KeyRowSchema = z.object({ r2_key: z.string() });
const countRowSchema = z.object({ count: z.number().int().nonnegative() });

export interface EntityAttachmentRefs {
  readonly entityType: string;
  readonly entityId: string;
  readonly attachmentIds: readonly string[];
  readonly now: number;
}

/**
 * Replaces what an entity refers to, in the transaction of the caller, and takes back the mark of the
 * sweep from what it refers to now. The sweep never deletes an attachment that is referred to here.
 */
export function writeEntityAttachmentRefs(tx: SqliteExecutor, refs: EntityAttachmentRefs): void {
  const { entityType, entityId, now } = refs;
  tx.run(
    "DELETE FROM collab_attachment_entity_refs WHERE entity_type = ? AND entity_id = ?",
    entityType,
    entityId,
  );
  for (const attachmentId of new Set(refs.attachmentIds)) {
    tx.run(
      `INSERT INTO collab_attachment_entity_refs (entity_type, entity_id, attachment_id, updated_at)
       VALUES (?, ?, ?, ?)`,
      entityType,
      entityId,
      attachmentId,
      now,
    );
    tx.run(
      `UPDATE collab_attachment_refs
       SET unreferenced_since = NULL
       WHERE attachment_id = ? AND unreferenced_since IS NOT NULL`,
      attachmentId,
    );
  }
}

export class CollabAttachmentRefStore {
  private readonly store: SqliteStore;
  private readonly blobStorage: CollabBlobStoragePort | undefined;
  private migrated = false;

  constructor(store: SqliteStore, options: CollabAttachmentRefStoreOptions = {}) {
    this.store = store;
    this.blobStorage = options.blobStorage;
    this.migrated = options.skipMigrations === true;
  }

  ensureMigrated(now: () => number = () => Date.now()): void {
    if (this.migrated) return;
    runNamespaceMigrations(this.store, [COLLAB_REVISIONS_MIGRATIONS], { now });
    this.migrated = true;
  }

  /** Registers an uploaded attachment immediately when written to R2 so it is tracked before `BodySettled`. */
  registerUpload(input: {
    readonly attachmentId: string;
    readonly r2Key: string;
    readonly uploadedAt: number;
  }): void {
    this.ensureMigrated(() => input.uploadedAt);
    this.store.run(
      `INSERT INTO collab_attachment_refs (attachment_id, r2_key, uploaded_at, unreferenced_since)
       VALUES (?, ?, ?, NULL)
       ON CONFLICT(attachment_id) DO NOTHING`,
      input.attachmentId,
      input.r2Key,
      input.uploadedAt,
    );
  }

  syncEntityAttachmentRefs(input: EntityAttachmentRefs): void {
    this.ensureMigrated(() => input.now);
    this.store.transaction((tx) => writeEntityAttachmentRefs(tx, input));
  }

  clearEntityAttachmentRefs(entityType: string, entityId: string): void {
    this.ensureMigrated();
    this.store.run(
      "DELETE FROM collab_attachment_entity_refs WHERE entity_type = ? AND entity_id = ?",
      entityType,
      entityId,
    );
  }

  getRef(attachmentId: string): CollabAttachmentRefRecord | null {
    this.ensureMigrated();
    const raw = this.store.get(
      `SELECT attachment_id, r2_key, uploaded_at, unreferenced_since
       FROM collab_attachment_refs
       WHERE attachment_id = ?`,
      attachmentId,
    );
    if (!raw) return null;
    const row = attachmentRefRowSchema.parse(raw);
    return {
      attachmentId: row.attachment_id,
      r2Key: row.r2_key,
      uploadedAt: row.uploaded_at,
      unreferencedSince: row.unreferenced_since,
    };
  }

  hasRefs(): boolean {
    this.ensureMigrated();
    const raw = this.store.get("SELECT COUNT(*) AS count FROM collab_attachment_refs");
    return raw ? countRowSchema.parse(raw).count > 0 : false;
  }

  purgeAll(): void {
    this.ensureMigrated();
    this.store.transaction((tx) => {
      tx.run("DELETE FROM collab_attachment_entity_refs");
      tx.run("DELETE FROM collab_attachment_refs");
    });
  }

  /**
   * Weekly mark-and-sweep (ADR-0069): collects every attachment ID referenced by live bodies
   * (`document_contents`, `tasks`, `projects`, `collab_attachment_entity_refs`) and retained
   * `collab_revisions` (inline + R2 overflow). Newly uploaded attachments within the upload grace
   * period are never marked unreferenced; attachments unreferenced for >= 30 days are deleted from R2.
   */
  async sweepUnreferenced(input: {
    readonly workspaceId: string;
    readonly now: number;
    readonly retentionMs?: number | undefined;
    readonly uploadGraceMs?: number | undefined;
  }): Promise<CollabAttachmentSweepResult> {
    this.ensureMigrated(() => input.now);
    const retentionMs = input.retentionMs ?? COLLAB_ATTACHMENT_RETENTION_MS;
    const uploadGraceMs = input.uploadGraceMs ?? COLLAB_ATTACHMENT_UPLOAD_GRACE_MS;

    if (!this.hasRefs()) {
      return { checked: 0, markedUnreferenced: 0, clearedUnreferenced: 0, purgedIds: [] };
    }

    // Fetch R2 overflow revision bodies asynchronously first, then re-read SQLite state and live
    // refs atomically inside one synchronous transaction so concurrent `BodySettled` writes during
    // `await blobStorage.get()` can never be overwritten or purged from a stale snapshot.
    const r2ReferencedIds = await this.collectR2RevisionAttachmentIds(input.workspaceId);

    let checked = 0;
    let markedUnreferenced = 0;
    let clearedUnreferenced = 0;
    const toPurge: { readonly attachmentId: string; readonly r2Key: string }[] = [];

    this.store.transaction((tx) => {
      const allRefs = tx
        .all(
          `SELECT attachment_id, r2_key, uploaded_at, unreferenced_since
           FROM collab_attachment_refs`,
        )
        .map((raw) => attachmentRefRowSchema.parse(raw));
      checked = allRefs.length;
      if (allRefs.length === 0) return;

      const referencedIds = this.collectSqliteReferencedAttachmentIds(tx, input.workspaceId);
      for (const id of r2ReferencedIds) referencedIds.add(id);

      for (const ref of allRefs) {
        if (referencedIds.has(ref.attachment_id)) {
          if (ref.unreferenced_since !== null) {
            tx.run(
              "UPDATE collab_attachment_refs SET unreferenced_since = NULL WHERE attachment_id = ?",
              ref.attachment_id,
            );
            clearedUnreferenced += 1;
          }
          continue;
        }
        if (input.now - ref.uploaded_at < uploadGraceMs) {
          continue;
        }
        if (ref.unreferenced_since === null) {
          tx.run(
            "UPDATE collab_attachment_refs SET unreferenced_since = ? WHERE attachment_id = ?",
            input.now,
            ref.attachment_id,
          );
          markedUnreferenced += 1;
          continue;
        }
        if (input.now - ref.unreferenced_since >= retentionMs) {
          toPurge.push({ attachmentId: ref.attachment_id, r2Key: ref.r2_key });
        }
      }
    });

    const purgedIds: string[] = [];
    for (const item of toPurge) {
      // Re-verify live SQLite refs and `unreferenced_since` right before each R2 delete so a
      // concurrent `BodySettled` during an earlier `await blobStorage.delete()` rescues this blob.
      const eligibleBeforeDelete = this.isEligibleForPurge(
        this.store,
        item.attachmentId,
        input.workspaceId,
        input.now,
        retentionMs,
        r2ReferencedIds,
      );
      if (!eligibleBeforeDelete) continue;
      if (this.blobStorage) {
        await this.blobStorage.delete(item.r2Key, () =>
          this.isEligibleForPurge(
            this.store,
            item.attachmentId,
            input.workspaceId,
            input.now,
            retentionMs,
            r2ReferencedIds,
          ),
        );
      }
      const removed = this.store.transaction((tx) => {
        if (
          !this.isEligibleForPurge(
            tx,
            item.attachmentId,
            input.workspaceId,
            input.now,
            retentionMs,
            r2ReferencedIds,
          )
        ) {
          return false;
        }
        tx.run("DELETE FROM collab_attachment_refs WHERE attachment_id = ?", item.attachmentId);
        return true;
      });
      if (removed) {
        purgedIds.push(item.attachmentId);
      }
    }

    return {
      checked,
      markedUnreferenced,
      clearedUnreferenced,
      purgedIds,
    };
  }

  private isEligibleForPurge(
    executor: SqliteExecutor,
    attachmentId: string,
    workspaceId: string,
    now: number,
    retentionMs: number,
    r2ReferencedIds: ReadonlySet<string>,
  ): boolean {
    if (r2ReferencedIds.has(attachmentId)) return false;
    const raw = executor.get(
      `SELECT attachment_id, r2_key, uploaded_at, unreferenced_since
       FROM collab_attachment_refs
       WHERE attachment_id = ?`,
      attachmentId,
    );
    if (!raw) return false;
    const row = attachmentRefRowSchema.parse(raw);
    if (row.unreferenced_since === null || now - row.unreferenced_since < retentionMs) {
      return false;
    }
    const liveRefs = this.collectSqliteReferencedAttachmentIds(executor, workspaceId);
    return !liveRefs.has(attachmentId);
  }

  private async collectR2RevisionAttachmentIds(workspaceId: string): Promise<Set<string>> {
    const referenced = new Set<string>();
    const hasRevisions = Boolean(
      this.store.get(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'collab_revisions'",
      ),
    );
    if (!hasRevisions) return referenced;

    const scannedKeys = new Set<string>();
    // Loop at most twice in case a new R2 revision is written while reading existing R2 blobs.
    for (let pass = 0; pass < 2; pass += 1) {
      const r2Rows = this.store
        .all("SELECT r2_key FROM collab_revisions WHERE r2_key IS NOT NULL")
        .map((raw) => r2KeyRowSchema.parse(raw))
        .filter((row) => !scannedKeys.has(row.r2_key));
      if (r2Rows.length === 0) break;
      if (!this.blobStorage) {
        throw new Error("Cannot sweep attachments while R2 revision bodies are unreadable.");
      }
      for (const row of r2Rows) {
        scannedKeys.add(row.r2_key);
        const text = await this.blobStorage.get(row.r2_key);
        if (!text) continue;
        for (const id of extractWorkspaceAttachmentIds(text, workspaceId)) {
          referenced.add(id);
        }
      }
    }
    return referenced;
  }

  private collectSqliteReferencedAttachmentIds(
    executor: SqliteExecutor,
    workspaceId: string,
  ): Set<string> {
    const referenced = new Set<string>();
    const addFromText = (text: string | null) => {
      if (!text) return;
      for (const id of extractWorkspaceAttachmentIds(text, workspaceId)) {
        referenced.add(id);
      }
    };

    for (const raw of executor.all(
      "SELECT DISTINCT attachment_id FROM collab_attachment_entity_refs",
    )) {
      referenced.add(attachmentIdRowSchema.parse(raw).attachment_id);
    }

    const existingTables = new Set(
      executor
        .all(
          `SELECT name FROM sqlite_master
           WHERE type = 'table' AND name IN ('document_contents', 'tasks', 'projects', 'collab_revisions')`,
        )
        .map((raw) => tableNameRowSchema.parse(raw).name),
    );

    if (existingTables.has("document_contents")) {
      for (const raw of executor.all(
        "SELECT markdown FROM document_contents WHERE markdown LIKE '%/attachments/%'",
      )) {
        addFromText(markdownRowSchema.parse(raw).markdown);
      }
    }
    if (existingTables.has("tasks")) {
      for (const raw of executor.all(
        "SELECT description_markdown AS markdown FROM tasks WHERE description_markdown LIKE '%/attachments/%'",
      )) {
        addFromText(markdownRowSchema.parse(raw).markdown);
      }
    }
    if (existingTables.has("projects")) {
      for (const raw of executor.all(
        "SELECT brief_markdown AS markdown FROM projects WHERE brief_markdown LIKE '%/attachments/%'",
      )) {
        addFromText(markdownRowSchema.parse(raw).markdown);
      }
    }

    if (existingTables.has("collab_revisions")) {
      for (const raw of executor.all(
        "SELECT body_json FROM collab_revisions WHERE body_json IS NOT NULL AND body_json LIKE '%/attachments/%'",
      )) {
        addFromText(z.object({ body_json: z.string() }).parse(raw).body_json);
      }
    }

    return referenced;
  }
}
