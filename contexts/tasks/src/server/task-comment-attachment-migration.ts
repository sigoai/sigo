import { extractWorkspaceAttachmentIds } from "@sigo/collab/schema";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

/** A migration has to run a statement. */
const NOTHING_ELSE = "SELECT 1;";

const rowSchema = z.object({ id: z.string(), body: z.string(), created_at: z.number() });

/**
 * Comments written before uploads were counted for them may refer to one, copied from a description
 * (ADR-0112). A new Workspace has no table of references yet, and no comments either.
 */
export function keepTaskCommentAttachments(tx: SqliteExecutor): string {
  const counted = tx.get(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'collab_attachment_entity_refs'",
  );
  if (!counted) return NOTHING_ELSE;
  const comments = tx.all(
    `SELECT id, body, created_at FROM task_comments
     WHERE deleted_at IS NULL AND body LIKE '%/attachments/%'`,
  );
  for (const raw of comments) {
    const { id, body, created_at: createdAt } = rowSchema.parse(raw);
    for (const attachmentId of extractWorkspaceAttachmentIds(body)) {
      tx.run(
        `INSERT OR IGNORE INTO collab_attachment_entity_refs
           (entity_type, entity_id, attachment_id, updated_at)
         VALUES ('task_comment', ?, ?, ?)`,
        id,
        attachmentId,
        createdAt,
      );
    }
  }
  return NOTHING_ELSE;
}
