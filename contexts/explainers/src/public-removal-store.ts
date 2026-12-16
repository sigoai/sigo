import type { NamespaceMigrationSet, SqliteStore } from "@sigo/sqlite-store";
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
