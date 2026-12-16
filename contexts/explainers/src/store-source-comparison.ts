import type { SqliteStore } from "@sigo/sqlite-store";
import { z } from "zod";

import type { ExplainerHistoryDays, ExplainerSummary, ExplainerVersionKey } from "./contract.ts";
import { explainerOriginSchema } from "./origin-contract.ts";
import {
  explainerSourceComparisonSchema,
  type ExplainerSourceComparison,
  type ExplainerSourceComparisonResponse,
} from "./source-comparison-contract.ts";
import { versionVisible } from "./store-retention.ts";

const rowSchema = z.object({
  publishedAt: z.number(),
  origin: z.string().nullable(),
  comparison: z.string().nullable(),
  checkedAt: z.number().int().nonnegative().nullable(),
  checkedCommit: z.string().nullable(),
});

function sourceRow(
  sqlite: SqliteStore,
  key: ExplainerVersionKey,
  latest: ExplainerSummary | undefined,
  days: ExplainerHistoryDays,
  publicVersion: number | undefined,
) {
  if (!latest || latest.deletedAt != null) return;
  const stored = sqlite.get(
    `SELECT published_at AS publishedAt, origin, source_comparison AS comparison, checked_at AS checkedAt, checked_commit AS checkedCommit
     FROM explainer_versions WHERE id = ? AND version = ?`,
    key.id,
    key.version,
  );
  if (!stored) return;
  const row = rowSchema.parse(stored);
  if (
    versionVisible(
      { version: key.version, ...row },
      latest.version,
      days,
      Date.now(),
      publicVersion,
    )
  )
    return row;
}

function readSourceComparison(
  sqlite: SqliteStore,
  key: ExplainerVersionKey,
  latest: ExplainerSummary | undefined,
  days: ExplainerHistoryDays,
  publicVersion: number | undefined,
): ExplainerSourceComparison | null | undefined {
  const row = sourceRow(sqlite, key, latest, days, publicVersion);
  if (row)
    return row.comparison === null
      ? null
      : explainerSourceComparisonSchema.parse(JSON.parse(row.comparison));
}

function saveSourceComparison(
  sqlite: SqliteStore,
  key: ExplainerVersionKey,
  latest: ExplainerSummary | undefined,
  days: ExplainerHistoryDays,
  publicVersion: number | undefined,
  comparison: ExplainerSourceComparison,
): "saved" | "missing" | "invalid" {
  const row = sourceRow(sqlite, key, latest, days, publicVersion);
  if (!row) return "missing";
  const repository = row.origin && explainerOriginSchema.parse(JSON.parse(row.origin)).repository;
  const paths = repository && repository.sourceFiles && new Set(repository.sourceFiles);
  if (
    !paths ||
    !repository ||
    repository.commit !== comparison.baselineCommit ||
    paths.size !== comparison.total ||
    comparison.comparedAt < row.publishedAt ||
    comparison.comparedAt > Date.now() + 60_000 ||
    comparison.changes.some(({ path }) => !paths.has(path))
  )
    return "invalid";
  sqlite.run(
    `UPDATE explainer_versions
     SET source_comparison = ?, source_compared_at = ?
     WHERE id = ? AND version = ?
       AND (source_compared_at IS NULL OR source_compared_at < ?)`,
    JSON.stringify(comparison),
    comparison.comparedAt,
    key.id,
    key.version,
    comparison.comparedAt,
  );
  return "saved";
}

interface SourceComparisonVersions {
  ensureMigrated(): void;
  current(id: string): ExplainerSummary | undefined;
  publicVersion(id: string): number | undefined;
}

export class ExplainerSourceComparisons {
  private readonly sqlite: SqliteStore;
  private readonly versions: SourceComparisonVersions;

  constructor(sqlite: SqliteStore, versions: SourceComparisonVersions) {
    this.sqlite = sqlite;
    this.versions = versions;
  }

  read(
    key: ExplainerVersionKey,
    days: ExplainerHistoryDays,
  ): ExplainerSourceComparison | null | undefined {
    this.versions.ensureMigrated();
    const latest = this.versions.current(key.id);
    return latest
      ? readSourceComparison(this.sqlite, key, latest, days, this.versions.publicVersion(key.id))
      : undefined;
  }

  readStatus(
    key: ExplainerVersionKey,
    days: ExplainerHistoryDays,
  ): ExplainerSourceComparisonResponse | undefined {
    this.versions.ensureMigrated();
    const latest = this.versions.current(key.id);
    const row = latest
      ? sourceRow(this.sqlite, key, latest, days, this.versions.publicVersion(key.id))
      : undefined;
    if (!row) return undefined;
    return {
      comparison:
        row.comparison === null
          ? null
          : explainerSourceComparisonSchema.parse(JSON.parse(row.comparison)),
      ...(row.checkedAt !== null && { checkedAt: row.checkedAt }),
      ...(row.checkedCommit !== null && { checkedCommit: row.checkedCommit }),
    };
  }

  save(
    key: ExplainerVersionKey,
    days: ExplainerHistoryDays,
    comparison: ExplainerSourceComparison,
  ): "saved" | "missing" | "invalid" {
    this.versions.ensureMigrated();
    const latest = this.versions.current(key.id);
    return latest
      ? saveSourceComparison(
          this.sqlite,
          key,
          latest,
          days,
          this.versions.publicVersion(key.id),
          comparison,
        )
      : "missing";
  }
}
