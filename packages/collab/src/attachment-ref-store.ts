import { runNamespaceMigrations, type SqliteStore } from "@sigo/sqlite-store";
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

  /** Replaces per-entity attachment references on `BodySettled` and clears `unreferenced_since` on active refs. */
  syncEntityAttachmentRefs(input: {
    readonly entityType: string;
    readonly entityId: string;
    readonly attachmentIds: readonly string[];
    readonly now: number;
  }): void {
    this.ensureMigrated(() => input.now);
    const deduped = [...new Set(input.attachmentIds)];
    this.store.transaction((tx) => {
      tx.run(
        "DELETE FROM collab_attachment_entity_refs WHERE entity_type = ? AND entity_id = ?",
        input.entityType,
        input.entityId,
      );
      for (const attachmentId of deduped) {
        tx.run(
          `INSERT INTO collab_attachment_entity_refs (entity_type, entity_id, attachment_id, updated_at)
           VALUES (?, ?, ?, ?)`,
          input.entityType,
          input.entityId,
          attachmentId,
          input.now,
        );
        tx.run(
          `UPDATE collab_attachment_refs
           SET unreferenced_since = NULL
           WHERE attachment_id = ? AND unreferenced_since IS NOT NULL`,
          attachmentId,
        );
      }
    });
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

    const allRefs = this.store
      .all(
        `SELECT attachment_id, r2_key, uploaded_at, unreferenced_since
         FROM collab_attachment_refs`,
      )
      .map((raw) => attachmentRefRowSchema.parse(raw));
    if (allRefs.length === 0) {
      return { checked: 0, markedUnreferenced: 0, clearedUnreferenced: 0, purgedIds: [] };
    }

    const referencedIds = await this.collectReferencedAttachmentIds(input.workspaceId);

    let markedUnreferenced = 0;
    let clearedUnreferenced = 0;
    const toPurge: { readonly attachmentId: string; readonly r2Key: string }[] = [];

    this.store.transaction((tx) => {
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
      if (this.blobStorage) {
        await this.blobStorage.delete(item.r2Key);
      }
      this.store.run(
        "DELETE FROM collab_attachment_refs WHERE attachment_id = ?",
        item.attachmentId,
      );
      purgedIds.push(item.attachmentId);
    }

    return {
      checked: allRefs.length,
      markedUnreferenced,
      clearedUnreferenced,
      purgedIds,
    };
  }

  private async collectReferencedAttachmentIds(workspaceId: string): Promise<Set<string>> {
    const referenced = new Set<string>();
    const addFromText = (text: string | null) => {
      if (!text) return;
      for (const id of extractWorkspaceAttachmentIds(text, workspaceId)) {
        referenced.add(id);
      }
    };

    for (const raw of this.store.all(
      "SELECT DISTINCT attachment_id FROM collab_attachment_entity_refs",
    )) {
      referenced.add(attachmentIdRowSchema.parse(raw).attachment_id);
    }

    const existingTables = new Set(
      this.store
        .all(
          `SELECT name FROM sqlite_master
           WHERE type = 'table' AND name IN ('document_contents', 'tasks', 'projects', 'collab_revisions')`,
        )
        .map((raw) => tableNameRowSchema.parse(raw).name),
    );

    if (existingTables.has("document_contents")) {
      for (const raw of this.store.all(
        "SELECT markdown FROM document_contents WHERE markdown LIKE '%/attachments/%'",
      )) {
        addFromText(markdownRowSchema.parse(raw).markdown);
      }
    }
    if (existingTables.has("tasks")) {
      for (const raw of this.store.all(
        "SELECT description_markdown AS markdown FROM tasks WHERE description_markdown LIKE '%/attachments/%'",
      )) {
        addFromText(markdownRowSchema.parse(raw).markdown);
      }
    }
    if (existingTables.has("projects")) {
      for (const raw of this.store.all(
        "SELECT brief_markdown AS markdown FROM projects WHERE brief_markdown LIKE '%/attachments/%'",
      )) {
        addFromText(markdownRowSchema.parse(raw).markdown);
      }
    }

    if (existingTables.has("collab_revisions")) {
      for (const raw of this.store.all(
        "SELECT markdown FROM collab_revisions WHERE markdown IS NOT NULL AND markdown LIKE '%/attachments/%'",
      )) {
        addFromText(markdownRowSchema.parse(raw).markdown);
      }
      const r2Rows = this.store
        .all("SELECT r2_key FROM collab_revisions WHERE r2_key IS NOT NULL")
        .map((raw) => r2KeyRowSchema.parse(raw));
      if (r2Rows.length > 0) {
        if (!this.blobStorage) {
          throw new Error("Cannot sweep attachments while R2 revision bodies are unreadable.");
        }
        for (const row of r2Rows) {
          const text = await this.blobStorage.get(row.r2_key);
          addFromText(text);
        }
      }
    }

    return referenced;
  }
}
