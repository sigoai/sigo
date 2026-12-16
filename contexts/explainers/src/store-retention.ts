import type { SqliteStore } from "@sigo/sqlite-store";
import type { SyncStore } from "@sigo/sync-store";
import { z } from "zod";

import {
  EXPLAINER_COLLECTION,
  EXPLAINER_RETENTION_MS,
  type ExplainerHistoryDays,
  type ExplainerHistory,
  type ExplainerSummary,
} from "./contract.ts";
import type { ExplainerContent } from "./store.ts";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export function versionVisible(
  row: { version: number; publishedAt: number },
  latest: number,
  days: ExplainerHistoryDays,
  now: number,
  publicVersion?: number,
): boolean {
  return (
    row.version === latest ||
    row.version === publicVersion ||
    days === null ||
    row.publishedAt >= now - days * DAY
  );
}

export async function purgeExpiredExplainers(
  sqlite: SqliteStore,
  sync: SyncStore,
  content: ExplainerContent,
  accountId: string,
  now: number,
): Promise<number | undefined> {
  const cutoff = now - EXPLAINER_RETENTION_MS;
  const expired = z
    .array(z.object({ id: z.uuid() }))
    .parse(
      sqlite.all(
        "SELECT id FROM explainer_summaries WHERE deleted_at <= ? ORDER BY deleted_at LIMIT 50",
        cutoff,
      ),
    );
  for (const { id } of expired) {
    try {
      await content.purgePrefix(`${accountId}/${id}/`);
    } catch {
      return now + HOUR;
    }
    await sync.write(now, (system) => {
      system.tx.run("DELETE FROM explainer_versions WHERE id = ?", id);
      system.tx.run("DELETE FROM explainer_summaries WHERE id = ?", id);
      system.emitChange({
        collection: EXPLAINER_COLLECTION,
        op: "delete",
        entityId: id,
        payload: null,
      });
    });
  }
  const next = z
    .object({ deletedAt: z.number().nullable() })
    .parse(sqlite.get("SELECT MIN(deleted_at) AS deletedAt FROM explainer_summaries")).deletedAt;
  return next === null ? undefined : Math.max(now + 1000, next + EXPLAINER_RETENTION_MS);
}

export function readExplainerHistory(
  sqlite: SqliteStore,
  latest: ExplainerSummary,
  days: ExplainerHistoryDays,
): ExplainerHistory {
  const rows = z
    .array(
      z.object({
        version: z.number(),
        publishedAt: z.number(),
        reason: z.string().nullable(),
      }),
    )
    .parse(
      sqlite.all(
        "SELECT version, published_at AS publishedAt, reason FROM explainer_versions WHERE id = ? ORDER BY version DESC",
        latest.id,
      ),
    );
  const now = Date.now();
  const versions = rows
    .filter((row) => versionVisible(row, latest.version, days, now))
    .map(({ version, publishedAt, reason }) => ({
      version,
      publishedAt,
      reason: reason ?? (version === 1 ? "First publication" : "Published an update"),
    }));
  return { days, hidden: rows.length - versions.length, versions };
}
