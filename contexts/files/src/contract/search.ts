import { z } from "zod";

import { validateRelativePath } from "./paths.ts";

// Repository-wide path search wire schemas and helpers for the Files channel (ADR-0038, SIGO-425).

/** Maximum matching entries streamed per `search` request (ADR-0038). */
export const FILES_SEARCH_MAX_RESULTS: number = 2_000;
/** Server-side deadline for indexing and streaming search results in milliseconds. */
export const FILES_SEARCH_DEADLINE_MS: number = 15_000;
/** Maximum accepted search query length in UTF-16 code units. */
export const FILES_SEARCH_MAX_QUERY_LENGTH: number = 512;
/** Default number of matching entries batched into a single `search.chunk` frame. */
export const FILES_SEARCH_CHUNK_SIZE: number = 200;
/** Default client-side input debounce window in milliseconds. */
export const FILES_SEARCH_DEBOUNCE_MS: number = 120;
/** Maximum number of files indexed by the bounded non-repository filesystem walk. */
export const FILES_SEARCH_NON_REPO_MAX_FILES: number = 50_000;
/** Maximum directory nesting depth traversed by the bounded non-repository walk. */
export const FILES_SEARCH_NON_REPO_MAX_DEPTH: number = 24;
/** Maximum highlight spans attached to a single matched path. */
export const FILES_SEARCH_MAX_SPANS_PER_ENTRY: number = 32;

const nonEmptyRelativePathSchema: z.ZodType<string> = z
  .string()
  .min(1)
  .superRefine((value, ctx) => {
    const checked = validateRelativePath(value);
    if (!checked.ok || checked.path.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: checked.ok ? "Path must not be empty." : checked.reason,
      });
    }
  });

/** Inclusive-start, exclusive-end UTF-16 character span inside a matched root-relative path. */
export type FilesSearchMatchSpan = readonly [number, number];

export const filesSearchMatchSpanSchema: z.ZodType<FilesSearchMatchSpan> = z
  .tuple([z.number().int().min(0).max(4096), z.number().int().min(1).max(4096)])
  .refine(([start, end]) => start < end, {
    message: "Match span end must be greater than start.",
  });

export type FilesSearchEntryKind = "dir" | "file" | "symlink";

export interface FilesSearchEntry {
  readonly path: string;
  readonly kind: FilesSearchEntryKind;
  readonly matches?: readonly FilesSearchMatchSpan[] | undefined;
}

export const filesSearchEntrySchema: z.ZodType<FilesSearchEntry> = z
  .strictObject({
    path: nonEmptyRelativePathSchema,
    kind: z.enum(["dir", "file", "symlink"]),
    matches: z.array(filesSearchMatchSpanSchema).max(FILES_SEARCH_MAX_SPANS_PER_ENTRY).optional(),
  })
  .superRefine((entry, ctx) => {
    if (!entry.matches) return;
    for (const [, end] of entry.matches) {
      if (end > entry.path.length) {
        ctx.addIssue({
          code: "custom",
          message: "Match span exceeds path length.",
        });
        return;
      }
    }
  });

export type FilesSearchRequest = {
  readonly id: number;
  readonly op: "search";
  readonly root: string;
  readonly query: string;
  readonly limit?: number | undefined;
};

export type FilesSearchChunkResponse = {
  readonly id: number;
  readonly op: "search.chunk";
  readonly root: string;
  readonly seq: number;
  readonly entries: readonly FilesSearchEntry[];
  readonly ancestors: readonly string[];
  readonly done: boolean;
  readonly totalMatches: number;
  readonly truncated: boolean;
  readonly indexTruncated?: boolean | undefined;
};

const requestIdSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const rootHandleSchema = z.string().min(1).max(128);

export const filesSearchRequestSchema: z.ZodType<FilesSearchRequest> = z.strictObject({
  id: requestIdSchema,
  op: z.literal("search"),
  root: rootHandleSchema,
  query: z.string().max(FILES_SEARCH_MAX_QUERY_LENGTH),
  limit: z.number().int().min(1).max(FILES_SEARCH_MAX_RESULTS).optional(),
});

export const filesSearchChunkResponseSchema: z.ZodType<FilesSearchChunkResponse> = z.strictObject({
  id: requestIdSchema,
  op: z.literal("search.chunk"),
  root: rootHandleSchema,
  seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  entries: z.array(filesSearchEntrySchema).max(FILES_SEARCH_MAX_RESULTS),
  ancestors: z.array(nonEmptyRelativePathSchema).max(FILES_SEARCH_MAX_RESULTS * 8),
  done: z.boolean(),
  totalMatches: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  truncated: z.boolean(),
  indexTruncated: z.boolean().optional(),
});

/** Collect sorted unique root-relative ancestor directories for a list of POSIX relative paths. */
export function collectAncestorDirs(
  paths: readonly string[],
  seen?: Set<string>,
): readonly string[] {
  const added: string[] = [];
  const visited = seen ?? new Set<string>();
  for (const relPath of paths) {
    let slash = relPath.indexOf("/");
    while (slash > 0) {
      const dir = relPath.slice(0, slash);
      if (!visited.has(dir)) {
        visited.add(dir);
        added.push(dir);
      }
      slash = relPath.indexOf("/", slash + 1);
    }
  }
  added.sort();
  return added;
}
