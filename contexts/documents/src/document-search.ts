import { normalizeQuery } from "@sigo/commands";
import { z } from "zod";

import { documentIdSchema, documentShortIdSchema } from "./document-ids.ts";
import { tokenizeDocumentSearchText } from "./document-search-tokenizer.ts";

// Account-wide Document full-text search contract (ADR-0069, SIGO-797).
// Mirrors Task search fan-out (`@sigo/tasks`) while adding FTS5 body search and clean snippets.

/** In-Workspace FTS5 query run by each Workspace's `WorkspaceStore`. */
export const SEARCH_DOCUMENTS_QUERY = "documents.search" as const;

/** HTTP endpoint searching Documents across the Account's Workspaces. */
export const DOCUMENTS_SEARCH_PATH = "/v1/workspaces/documents/search" as const;

/** Most Workspaces one search request queries; preferred (recently used) Workspaces go first. */
export const DOCUMENT_SEARCH_WORKSPACE_LIMIT: number = 10;

/** Time each Workspace gets to answer; slower Workspaces are skipped and the response is marked incomplete. */
export const DOCUMENT_SEARCH_WORKSPACE_TIMEOUT_MS: number = 2_000;

/** Most hits one response carries (and one Workspace contributes). */
export const DOCUMENT_SEARCH_RESULT_LIMIT: number = 50;

/** Most preferred Workspace ids a client may send as an ordering hint. */
export const DOCUMENT_SEARCH_PREFERRED_LIMIT: number = 5;

/** Longest query accepted, in UTF-16 units after normalization. */
export const DOCUMENT_SEARCH_QUERY_MAX_LENGTH: number = 200;

const CJK_CHARACTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * Whether a query is worth a Document full-text search: at least 2 characters for Latin text, or
 * any CJK character, with at least one word-like token after segmentation.
 */
export function isDocumentSearchQuery(query: string): boolean {
  const normalized = normalizeQuery(query);
  if (normalized.length === 0 || normalized.length > DOCUMENT_SEARCH_QUERY_MAX_LENGTH) return false;
  if (normalized.length < 2 && !CJK_CHARACTER.test(normalized)) return false;
  return tokenizeDocumentSearchText(normalized).length > 0;
}

export const searchDocumentsInputSchema: z.ZodObject<{
  query: z.ZodString;
  limit: z.ZodNumber;
}> = z.object({
  query: z.string().min(1).max(DOCUMENT_SEARCH_QUERY_MAX_LENGTH),
  limit: z.number().int().min(1).max(DOCUMENT_SEARCH_RESULT_LIMIT),
});
export type SearchDocumentsInput = z.infer<typeof searchDocumentsInputSchema>;

const preferredWorkspaceIdSchema = z.string().min(1).max(64);

const documentSearchRequestSchema = z.object({
  q: searchDocumentsInputSchema.shape.query.refine(isDocumentSearchQuery),
  prefer: z
    .string()
    .transform((value) => value.split(","))
    .pipe(z.array(preferredWorkspaceIdSchema).max(DOCUMENT_SEARCH_PREFERRED_LIMIT))
    .optional(),
});

/** Validated cross-Workspace Document search request. */
export interface DocumentSearchRequest {
  readonly query: string;
  readonly preferredWorkspaceIds: readonly string[];
}

/**
 * Parses `GET /v1/workspaces/documents/search?q=<query>&prefer=<id,id>`.
 * Returns `undefined` when the query is invalid or `prefer` exceeds bounds.
 */
export function parseDocumentSearchRequest(
  params: URLSearchParams,
): DocumentSearchRequest | undefined {
  const parsed = documentSearchRequestSchema.safeParse({
    q: params.get("q") ?? undefined,
    prefer: params.get("prefer") ?? undefined,
  });
  if (!parsed.success) return undefined;
  return { query: parsed.data.q.trim(), preferredWorkspaceIds: parsed.data.prefer ?? [] };
}

export const documentSearchMatchedFieldSchema: z.ZodEnum<{
  title: "title";
  body: "body";
}> = z.enum(["title", "body"]);
export type DocumentSearchMatchedField = z.infer<typeof documentSearchMatchedFieldSchema>;

/** One Document hit inside a Workspace, with matched tier, relevance score, and raw-text snippet. */
export const workspaceDocumentHitSchema: z.ZodObject<{
  documentId: typeof documentIdSchema;
  shortId: typeof documentShortIdSchema;
  title: z.ZodString;
  parentTitle: z.ZodNullable<z.ZodString>;
  snippet: z.ZodNullable<z.ZodString>;
  matchedIn: typeof documentSearchMatchedFieldSchema;
  score: z.ZodNumber;
}> = z.object({
  documentId: documentIdSchema,
  shortId: documentShortIdSchema,
  title: z.string(),
  parentTitle: z.string().nullable(),
  snippet: z.string().nullable(),
  matchedIn: documentSearchMatchedFieldSchema,
  score: z.number(),
});
export type WorkspaceDocumentHit = z.infer<typeof workspaceDocumentHitSchema>;

export const searchDocumentsResultSchema: z.ZodObject<{
  hits: z.ZodArray<typeof workspaceDocumentHitSchema>;
}> = z.object({ hits: z.array(workspaceDocumentHitSchema) });
export type SearchDocumentsResult = z.infer<typeof searchDocumentsResultSchema>;

/** Cross-Workspace Document search hit returned by `/v1/workspaces/documents/search` and local MiniSearch. */
export const documentSearchHitSchema: z.ZodObject<{
  workspaceId: z.ZodString;
  documentId: typeof documentIdSchema;
  shortId: typeof documentShortIdSchema;
  title: z.ZodString;
  parentTitle: z.ZodNullable<z.ZodString>;
  snippet: z.ZodNullable<z.ZodString>;
  matchedIn: typeof documentSearchMatchedFieldSchema;
  score: z.ZodNumber;
}> = z.object({
  workspaceId: z.string().min(1),
  documentId: documentIdSchema,
  shortId: documentShortIdSchema,
  title: z.string(),
  parentTitle: z.string().nullable(),
  snippet: z.string().nullable(),
  matchedIn: documentSearchMatchedFieldSchema,
  score: z.number(),
});
export type DocumentSearchHit = z.infer<typeof documentSearchHitSchema>;

export const documentSearchResponseSchema: z.ZodObject<{
  hits: z.ZodArray<typeof documentSearchHitSchema>;
  incomplete: z.ZodBoolean;
}> = z.object({
  hits: z.array(documentSearchHitSchema).max(DOCUMENT_SEARCH_RESULT_LIMIT),
  incomplete: z.boolean(),
});
export type DocumentSearchResponse = z.infer<typeof documentSearchResponseSchema>;

/** Best hit first: title hits before body hits, then higher score, then stable documentId. */
export function compareDocumentHits(
  a: Pick<WorkspaceDocumentHit, "matchedIn" | "score" | "documentId">,
  b: Pick<WorkspaceDocumentHit, "matchedIn" | "score" | "documentId">,
): number {
  const tierA = a.matchedIn === "title" ? 0 : 1;
  const tierB = b.matchedIn === "title" ? 0 : 1;
  if (tierA !== tierB) return tierA - tierB;
  if (b.score !== a.score) return b.score - a.score;
  return a.documentId < b.documentId ? -1 : a.documentId > b.documentId ? 1 : 0;
}
