import type { NamespaceMigrationSet, SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import { explainerSummarySchema, type ExplainerList, type ExplainerSummary } from "./contract.ts";

const storedSummarySchema = z
  .object({ publicationTerminal: z.string().nullable() })
  .passthrough()
  .transform(({ publicationTerminal, ...row }) =>
    explainerSummarySchema.parse({
      ...row,
      publicationTerminal:
        publicationTerminal === null ? undefined : (JSON.parse(publicationTerminal) as unknown),
    }),
  );

export const explainerMigrations: NamespaceMigrationSet = {
  namespace: "explainer",
  prefix: "explainer_",
  migrations: [
    {
      version: 1,
      name: "create_explainers",
      sql: `
      CREATE TABLE explainer_summaries (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        version INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE explainer_versions (
        id TEXT NOT NULL REFERENCES explainer_summaries(id),
        version INTEGER NOT NULL,
        title TEXT NOT NULL,
        source_note TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        published_at INTEGER NOT NULL,
        object_key TEXT NOT NULL,
          publish_id TEXT UNIQUE,
          publish_digest TEXT,
        PRIMARY KEY (id, version)
      );
      CREATE TABLE explainer_staged_content (
        object_key TEXT PRIMARY KEY
      );
      CREATE TABLE explainer_lifecycle (
        deleting INTEGER NOT NULL
      );
    `,
    },
    {
      version: 2,
      name: "add_explainer_lifecycle_and_history",
      sql: `
        ALTER TABLE explainer_versions ADD COLUMN reason TEXT;
        ALTER TABLE explainer_summaries ADD COLUMN last_used_at INTEGER;
        ALTER TABLE explainer_summaries ADD COLUMN deleted_at INTEGER;
        CREATE INDEX explainer_deleted_idx ON explainer_summaries (deleted_at) WHERE deleted_at IS NOT NULL;
      `,
    },
    {
      version: 3,
      name: "record_explainer_publication_origin",
      sql: `
        ALTER TABLE explainer_versions ADD COLUMN origin TEXT;
        CREATE TABLE explainer_publication_files (
          key TEXT PRIMARY KEY,
          id TEXT NOT NULL REFERENCES explainer_summaries(id) ON DELETE CASCADE
        );
      `,
    },
    {
      version: 4,
      name: "record_explainer_publication_terminal",
      sql: "ALTER TABLE explainer_summaries ADD COLUMN publication_terminal TEXT;",
    },
    {
      version: 5,
      name: "record_explainer_source_comparisons",
      sql: `
        ALTER TABLE explainer_versions ADD COLUMN source_comparison TEXT;
        ALTER TABLE explainer_versions ADD COLUMN source_compared_at INTEGER;
      `,
    },
    {
      version: 6,
      name: "record_explainer_code_checks",
      sql: `
        ALTER TABLE explainer_versions ADD COLUMN checked_at INTEGER;
        ALTER TABLE explainer_versions ADD COLUMN checked_commit TEXT;
      `,
    },
  ],
};

export const summaryColumns =
  "id, title, version, created_at AS createdAt, updated_at AS updatedAt, COALESCE(last_used_at, created_at) AS lastUsedAt, deleted_at AS deletedAt, publication_terminal AS publicationTerminal, COALESCE((SELECT p.desktop FROM explainersearch_versions p WHERE p.id = explainer_summaries.id AND p.version = explainer_summaries.version), 0) AS thumbnail";

export function readExplainerSummary(
  sqlite: SqliteExecutor,
  id: string,
): ExplainerSummary | undefined {
  const row = sqlite.get(`SELECT ${summaryColumns} FROM explainer_summaries WHERE id = ?`, id);
  return row ? storedSummarySchema.parse(row) : undefined;
}

export function readExplainerSummaries(
  tx: SqliteExecutor,
  oldestDeletedAt: number,
): ExplainerSummary[] {
  return tx
    .all(
      `SELECT ${summaryColumns} FROM explainer_summaries
         WHERE deleted_at IS NULL OR deleted_at > ? ORDER BY updated_at DESC, id`,
      oldestDeletedAt,
    )
    .map((row) => storedSummarySchema.parse(row));
}

export function readExplainerList(tx: SqliteExecutor, oldestDeletedAt: number): ExplainerList {
  return {
    items: readExplainerSummaries(tx, oldestDeletedAt).filter(({ deletedAt }) => deletedAt == null),
    bytes: readExplainerBytes(tx),
  };
}

export function readExplainerBytes(tx: SqliteExecutor): number {
  return z
    .object({ total: z.number().int().nonnegative() })
    .parse(tx.get("SELECT COALESCE(SUM(bytes), 0) AS total FROM explainer_versions")).total;
}

export const stagedRowSchema: z.ZodObject<{ key: z.ZodString }> = z.object({ key: z.string() });
