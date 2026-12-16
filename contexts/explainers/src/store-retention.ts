import type { SqliteStore } from "@sigo/sqlite-store";
import type { SyncStore } from "@sigo/sync-store";
import { z } from "zod";

import {
  EXPLAINER_COLLECTION,
  EXPLAINER_RETENTION_MS,
  type ExplainerHistoryDays,
  type ExplainerHistory,
  type ExplainerSummary,
  explainerOriginSchema,
  type ExplainerVersion,
  type ExplainerVersionKey,
} from "./contract.ts";
import type { ExplainerResult } from "./server.ts";
import type { ExplainerContent } from "./store-publication.ts";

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
  publicVersion?: number,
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
    .filter((row) => versionVisible(row, latest.version, days, now, publicVersion))
    .map(({ version, publishedAt, reason }) => ({
      version,
      publishedAt,
      reason: reason ?? (version === 1 ? "First publication" : "Published an update"),
    }));
  return { days, hidden: rows.length - versions.length, versions };
}

const versionRowSchema = z.object({
  title: z.string(),
  sourceNote: z.string(),
  bytes: z.number(),
  publishedAt: z.number(),
  objectKey: z.string(),
  origin: z.string().nullable(),
  checkedAt: z.number().int().nonnegative().nullable(),
  checkedCommit: z.string().nullable(),
});

export async function readExplainerVersion(
  sqlite: SqliteStore,
  content: ExplainerContent,
  { id, version }: ExplainerVersionKey,
  days: ExplainerHistoryDays,
  currentSummary: () => ExplainerSummary | undefined,
  publicVersion?: () => number | undefined,
): Promise<ExplainerResult<ExplainerVersion>> {
  const latest = currentSummary();
  if (!latest || latest.deletedAt != null) return { ok: false, code: "NOT_FOUND" };
  const stored = sqlite.get(
    `SELECT title, source_note AS sourceNote, bytes, published_at AS publishedAt, object_key AS objectKey, origin, checked_at AS checkedAt, checked_commit AS checkedCommit
     FROM explainer_versions WHERE id = ? AND version = ?`,
    id,
    version,
  );
  if (!stored) return { ok: false, code: "NOT_FOUND" };
  const {
    objectKey,
    origin: savedOrigin,
    checkedAt,
    checkedCommit,
    ...metadata
  } = versionRowSchema.parse(stored);
  if (
    !versionVisible({ version, ...metadata }, latest.version, days, Date.now(), publicVersion?.())
  )
    return { ok: false, code: "NOT_FOUND" };
  try {
    const html = await content.get(objectKey);
    const current = currentSummary();
    if (
      !current ||
      current.deletedAt != null ||
      !versionVisible(
        { version, ...metadata },
        current.version,
        days,
        Date.now(),
        publicVersion?.(),
      )
    )
      return { ok: false, code: "NOT_FOUND" };
    const origin =
      savedOrigin === null ? undefined : explainerOriginSchema.parse(JSON.parse(savedOrigin));
    if (html !== undefined) {
      return {
        ok: true,
        value: {
          id,
          version,
          html,
          ...metadata,
          ...(origin && { origin }),
          ...(checkedAt !== null && { checkedAt }),
          ...(checkedCommit !== null && { checkedCommit }),
        },
      };
    }
  } catch {
    return { ok: false, code: "STORAGE_UNAVAILABLE" };
  }
  return { ok: false, code: "STORAGE_UNAVAILABLE" };
}
