import {
  DOCUMENTS_SEARCH_PATH,
  DOCUMENT_SEARCH_PREFERRED_LIMIT,
  documentSearchResponseSchema,
  type DocumentSearchResponse,
} from "../document-search.ts";

// Client for account-wide Document full-text search (ADR-0069, SIGO-797).
// Validates every response with Zod because the palette treats server payloads as untrusted input.

export interface SearchWorkspaceDocumentsOptions {
  /** Account Service origin. */
  readonly origin: string;
  /** Authenticated Account transport (Bearer token or Desktop bridge). */
  readonly fetch: (request: Request) => Promise<Response>;
  readonly query: string;
  /** Recently visited Workspace IDs to query first (IDs only). */
  readonly preferredWorkspaceIds?: readonly string[] | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Thrown for any non-success Document search response; the palette falls back to local MiniSearch. */
export class DocumentSearchError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Document search failed (${String(status)})`);
    this.name = "DocumentSearchError";
    this.status = status;
  }
}

export async function searchWorkspaceDocuments(
  options: SearchWorkspaceDocumentsOptions,
): Promise<DocumentSearchResponse> {
  const url = new URL(DOCUMENTS_SEARCH_PATH, options.origin);
  url.searchParams.set("q", options.query);
  const preferred = options.preferredWorkspaceIds?.slice(0, DOCUMENT_SEARCH_PREFERRED_LIMIT) ?? [];
  if (preferred.length > 0) url.searchParams.set("prefer", preferred.join(","));
  const response = await options.fetch(
    new Request(url.href, { method: "GET", ...(options.signal && { signal: options.signal }) }),
  );
  if (!response.ok) throw new DocumentSearchError(response.status);
  return documentSearchResponseSchema.parse(await response.json());
}
