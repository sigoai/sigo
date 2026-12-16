import type { NamespaceMigrationSet, SqliteExecutor, SqliteStore } from "@sigo/sqlite-store";
import type { SyncStore } from "@sigo/sync-store";
import { z } from "zod";

import type { ExplainerSearchHit, ExplainerSearchResult } from "./search-contract.ts";
import { extractExplainerText } from "./store-preview.ts";

export const explainerSearchMigrations: NamespaceMigrationSet = {
  namespace: "explainer_search",
  prefix: "explainersearch_",
  migrations: [
    {
      version: 1,
      name: "create_explainer_search",
      sql: (tx) => {
        tx.exec(`
          CREATE TABLE explainersearch_versions (
            id TEXT NOT NULL,
            version INTEGER NOT NULL,
            desktop INTEGER NOT NULL,
            phone INTEGER NOT NULL,
            overflow INTEGER NOT NULL,
            PRIMARY KEY (id, version),
            FOREIGN KEY (id, version) REFERENCES explainer_versions(id, version) ON DELETE CASCADE
          );
          CREATE TABLE explainersearch_text (
            id TEXT PRIMARY KEY REFERENCES explainer_summaries(id) ON DELETE CASCADE,
            body TEXT
          );
          CREATE VIRTUAL TABLE explainersearch_index USING fts5(
            id UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2'
          );
          CREATE TRIGGER explainersearch_purge AFTER DELETE ON explainer_summaries
          BEGIN
            DELETE FROM explainersearch_index WHERE id = OLD.id;
          END;
        `);
        const summaries = z
          .array(z.object({ id: z.uuid(), title: z.string() }))
          .parse(tx.all("SELECT id, title FROM explainer_summaries"));
        for (const { id, title } of summaries) replaceExplainerSearch(tx, id, title, null);
        return "";
      },
    },
  ],
};

const segmenter = new Intl.Segmenter("und", { granularity: "word" });
const searchWords = (text: string) =>
  Array.from(segmenter.segment(text), (part) => (part.isWordLike ? part.segment : "")).filter(
    Boolean,
  );
const fold = (text: string) =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "");
const normalizeTokens = (text: string) =>
  searchWords(fold(text))
    .flatMap((part) => part.split(/[^\p{L}\p{N}]+/u))
    .filter(Boolean);

export function explainerSearchTerms(text: string): string {
  return normalizeTokens(text).join(" ");
}

export function replaceExplainerSearch(
  tx: SqliteExecutor,
  id: string,
  title: string,
  body: string | null,
): void {
  tx.run("DELETE FROM explainersearch_index WHERE id = ?", id);
  tx.run(
    "INSERT INTO explainersearch_index VALUES (?, ?, ?)",
    id,
    explainerSearchTerms(title),
    explainerSearchTerms(body ?? ""),
  );
  tx.run("INSERT OR REPLACE INTO explainersearch_text VALUES (?, ?)", id, body);
}

const searchRowSchema = z.object({
  id: z.uuid(),
  version: z.number(),
  title: z.string(),
  updatedAt: z.number(),
  body: z.string(),
  thumbnail: z.number(),
});

function excerpt(
  text: string,
  query: string,
  tokens: string[],
): Pick<ExplainerSearchHit, "match" | "before" | "after"> {
  const normalized = text.toLowerCase();
  let index = normalized.indexOf(query.toLowerCase());
  let end = index + query.length;
  if (index < 0) {
    for (const part of segmenter.segment(text)) {
      if (!part.isWordLike || !tokens.some((token) => fold(part.segment).startsWith(token)))
        continue;
      index = part.index;
      end = index + part.segment.length;
      break;
    }
  }
  if (index < 0) return { match: "", before: text.slice(0, 80), after: "" };
  return {
    match: text.slice(index, Math.min(end, index + 240)),
    before: (index > 44 ? "…" : "") + text.slice(Math.max(0, index - 44), index),
    after: text.slice(end, end + 60) + (end + 60 < text.length ? "…" : ""),
  };
}

export function searchExplainers(
  tx: SqliteExecutor,
  query: string,
  ids?: readonly string[],
): ExplainerSearchResult {
  if (ids?.length === 0) return { hits: [] };
  return searchExplainerIndex(query, (expression) =>
    tx.all(
      `SELECT s.id, s.version, s.title, s.updated_at AS updatedAt, COALESCE(t.body, '') AS body, COALESCE(p.desktop, 0) AS thumbnail
       FROM explainersearch_index
       JOIN explainer_summaries s ON s.id = explainersearch_index.id
       JOIN explainersearch_text t ON t.id = s.id
       LEFT JOIN explainersearch_versions p ON p.id = s.id AND p.version = s.version
       WHERE explainersearch_index MATCH ? AND s.deleted_at IS NULL
         AND (? IS NULL OR s.id IN (SELECT value FROM json_each(?)))
       ORDER BY bm25(explainersearch_index, 0, 5, 1), s.updated_at DESC, s.id
       LIMIT 30`,
      expression,
      ids ? 1 : null,
      ids ? JSON.stringify(ids) : null,
    ),
  );
}

export function searchExplainerIndex(
  query: string,
  read: (expression: string) => unknown[],
): ExplainerSearchResult {
  const tokens = [...new Set(normalizeTokens(query))].slice(0, 16);
  if (tokens.length === 0) return { hits: [] };
  const expression = tokens.map((token) => `"${token}"*`).join(" ");
  const rows = read(expression);
  return {
    hits: rows.map((raw) => {
      const { id, version, title, updatedAt, body, thumbnail } = searchRowSchema.parse(raw);
      const titleWords = normalizeTokens(title);
      const titleMatch = tokens.every((token) => titleWords.some((word) => word.startsWith(token)));
      const { match, before, after } = excerpt(titleMatch ? title : body, query, tokens);
      return {
        id,
        version,
        title,
        updatedAt,
        thumbnail,
        matchedIn: titleMatch ? "title" : "body",
        match,
        before,
        after,
      };
    }),
  };
}

const pendingRowSchema = z.object({ id: z.uuid(), title: z.string(), key: z.string() });

export async function backfillExplainerSearch(
  store: SqliteStore,
  read: (key: string) => Promise<string | undefined>,
): Promise<boolean> {
  const batch = store.all(`
    SELECT s.id, s.title, v.object_key AS key
      FROM explainersearch_text t
      JOIN explainer_summaries s ON s.id = t.id
      JOIN explainer_versions v ON v.id = s.id AND v.version = s.version
      WHERE t.body IS NULL AND s.deleted_at IS NULL
      ORDER BY s.updated_at DESC, s.id
      LIMIT 8
  `);
  let retry = false;
  for (const row of batch) {
    const { id, title, key } = pendingRowSchema.parse(row);
    try {
      const html = await read(key);
      if (html === undefined) retry = true;
      else {
        const body = extractExplainerText(html);
        store.transaction((tx) => replaceExplainerSearch(tx, id, title, body));
      }
    } catch {
      // Keep the pending row so a transient content-store failure can be retried.
      retry = true;
    }
  }
  return retry || batch.length === 8;
}

export const SEARCH_BACKFILL_ALARM = "search-backfill";

export async function fillExplainerSearchIndex(
  sqlite: SqliteStore,
  sync: SyncStore,
  content: { get(key: string): Promise<string | undefined> },
): Promise<void> {
  const pending = await backfillExplainerSearch(sqlite, (key) => content.get(key));
  if (pending && !sync.hasAlarm(SEARCH_BACKFILL_ALARM)) {
    const now = Date.now();
    await sync.write(now, (context) =>
      context.scheduleAlarm(SEARCH_BACKFILL_ALARM, now + 60 * 60 * 1000),
    );
  }
}
