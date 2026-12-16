import type { NamespaceMigrationSet, SqliteStore } from "@sigo/sqlite-store";
import type { SyncStore } from "@sigo/sync-store";
import { z } from "zod";

export const publicRemovalMigrations: NamespaceMigrationSet = {
  namespace: "explainerremoval",
  prefix: "explainerremoval_",
  migrations: [
    {
      version: 1,
      name: "fence_public_takedown",
      sql: `CREATE TABLE explainerremoval_state (
      id TEXT PRIMARY KEY,
      decision_id TEXT NOT NULL,
      reported_slug TEXT NOT NULL,
      removed_at INTEGER NOT NULL,
      applied INTEGER NOT NULL DEFAULT 0
    );`,
    },
  ],
};

export interface PublicRemovalCommand {
  id: string;
  decisionId: string;
  reportedSlug: string;
}

export interface PublicRemovalReceipt {
  decisionId: string;
  removedAt: number;
}
export interface PublicRemoval extends PublicRemovalReceipt {
  id: string;
  reportedSlug: string;
  applied: number;
}

const removalSchema: z.ZodType<PublicRemoval> = z.object({
  id: z.uuid(),
  decisionId: z.uuid(),
  reportedSlug: z.uuid(),
  removedAt: z.number().int(),
  applied: z.number().int(),
});

const columns =
  "id, decision_id AS decisionId, reported_slug AS reportedSlug, removed_at AS removedAt, applied";

export function readPublicRemoval(sqlite: SqliteStore, id: string): PublicRemoval | undefined {
  const row = sqlite.get(`SELECT ${columns} FROM explainerremoval_state WHERE id = ?`, id);
  return row && removalSchema.parse(row);
}

export function pendingPublicRemovals(sqlite: SqliteStore): PublicRemoval[] {
  return z
    .array(removalSchema)
    .parse(sqlite.all(`SELECT ${columns} FROM explainerremoval_state WHERE applied = 0`));
}

export async function beginPublicRemoval(
  sqlite: SqliteStore,
  sync: SyncStore,
  request: PublicRemovalCommand,
  alarm: string,
  retryMs: number,
): Promise<PublicRemoval> {
  const { id, decisionId, reportedSlug } = request;
  const prior = readPublicRemoval(sqlite, id);
  if (prior) return prior;
  const now = Date.now();
  await sync.write(now, (system) => {
    system.tx.run(
      "INSERT INTO explainerremoval_state (id, decision_id, reported_slug, removed_at) VALUES (?, ?, ?, ?)",
      id,
      decisionId,
      reportedSlug,
      now,
    );
    system.tx.run("DELETE FROM explainerpublic_reviews WHERE id = ?", id);
    system.scheduleAlarm(alarm, now + retryMs);
  });
  return { ...request, removedAt: now, applied: 0 };
}

export async function applyPublicRemoval(
  sqlite: SqliteStore,
  bucket: { remove(id: string, slugs: string[]): Promise<void> } | undefined,
  removal: PublicRemoval,
  aliases: readonly (string | null | undefined)[],
): Promise<number | null> {
  if (!bucket) return null;
  const slugs = [...new Set(aliases.filter((slug) => typeof slug === "string"))];
  try {
    await bucket.remove(removal.id, slugs);
  } catch {
    return null;
  }
  const appliedAt = Date.now();
  sqlite.transaction((tx) => {
    tx.run(
      "UPDATE explainerremoval_state SET applied = 1, removed_at = ? WHERE id = ?",
      appliedAt,
      removal.id,
    );
    tx.run("DELETE FROM explainerpublic_links WHERE id = ?", removal.id);
  });
  return appliedAt;
}
