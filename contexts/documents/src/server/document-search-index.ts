import type { SqliteExecutor } from "@sigo/sqlite-store";
import { WorkspaceStoreError, type WorkspaceQueryContext } from "@sigo/workspaces/server";
import { z } from "zod";

import { documentIdSchema, documentShortIdSchema } from "../document-ids.ts";
import {
  buildFts5MatchQuery,
  documentTextMatchesAllTokens,
  documentTextMatchesAnyToken,
  extractDocumentSearchSnippet,
  segmentDocumentSearchText,
  tokenizeDocumentSearchText,
} from "../document-search-tokenizer.ts";
import {
  compareDocumentHits,
  searchDocumentsInputSchema,
  type SearchDocumentsResult,
  type WorkspaceDocumentHit,
} from "../document-search.ts";

// Server-side SQLite FTS5 index maintenance and `documents.search` query inside `WorkspaceStore`
// (ADR-0069, SIGO-797). Pre-segments title and body with the shared `Intl.Segmenter` tokenizer so
// CJK words and English prefixes match identically to client MiniSearch.

const searchRowSchema = z.object({
  documentId: documentIdSchema,
  shortId: documentShortIdSchema,
  title: z.string(),
  parentTitle: z.string().nullable(),
  plainText: z.string(),
  rank: z.number(),
});

/** Replaces one Document's FTS5 row with `Intl.Segmenter`-segmented title and plain-text body. */
export function upsertDocumentSearchIndex(
  tx: SqliteExecutor,
  input: {
    readonly documentId: string;
    readonly title: string;
    readonly plainText: string;
  },
): void {
  tx.run("DELETE FROM document_search WHERE document_id = ?", input.documentId);
  tx.run(
    "INSERT INTO document_search (document_id, title, body) VALUES (?, ?, ?)",
    input.documentId,
    segmentDocumentSearchText(input.title),
    segmentDocumentSearchText(input.plainText),
  );
}

/** Removes one Document's FTS5 row from `document_search`. */
export function deleteDocumentSearchIndex(tx: SqliteExecutor, documentId: string): void {
  tx.run("DELETE FROM document_search WHERE document_id = ?", documentId);
}

/** Runs `documents.search` against `document_search` FTS5, excluding soft-deleted Documents. */
export function handleSearchDocumentsQuery(
  ctx: WorkspaceQueryContext,
  rawPayload: unknown,
): SearchDocumentsResult {
  const parsed = searchDocumentsInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid searchDocuments query.");
  }

  const rawQuery = parsed.data.query.trim();
  const matchExpr = buildFts5MatchQuery(rawQuery);
  if (!matchExpr) return { hits: [] };

  const queryTokens = tokenizeDocumentSearchText(rawQuery);
  const rows = ctx.store.all(
    `SELECT
       d.id AS documentId,
       d.short_id AS shortId,
       d.title AS title,
       p.title AS parentTitle,
       COALESCE(c.plain_text, '') AS plainText,
       bm25(document_search, 0.0, 5.0, 1.0) AS rank
     FROM document_search
     JOIN documents d ON d.id = document_search.document_id
     LEFT JOIN documents p ON p.id = d.parent_id AND p.deleted_at IS NULL
     LEFT JOIN document_contents c ON c.document_id = d.id
     WHERE document_search MATCH ?
       AND d.deleted_at IS NULL
     ORDER BY rank ASC, d.updated_at DESC, d.id ASC
     LIMIT ?`,
    matchExpr,
    parsed.data.limit,
  );

  const hits: WorkspaceDocumentHit[] = [];
  for (const raw of rows) {
    const row = searchRowSchema.parse(raw);
    const matchedTitle = documentTextMatchesAllTokens(row.title, queryTokens);
    const matchedIn = matchedTitle ? "title" : "body";
    const bodyHasMatch = !matchedTitle || documentTextMatchesAnyToken(row.plainText, queryTokens);
    const snippet = bodyHasMatch ? extractDocumentSearchSnippet(row.plainText, rawQuery) : null;
    // FTS5 `bm25()` returns negative numbers where more negative means better match.
    const score = Number.isFinite(row.rank) ? Math.max(0, -row.rank) : 0;
    hits.push({
      documentId: row.documentId,
      shortId: row.shortId,
      title: row.title,
      parentTitle: row.parentTitle,
      snippet,
      matchedIn,
      score,
    });
  }

  return { hits: hits.sort(compareDocumentHits).slice(0, parsed.data.limit) };
}
