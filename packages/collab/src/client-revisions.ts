// Client revision API: list, read, and restore Description revisions over HTTP.
import { z } from "zod";

import {
  collabRevisionDetailSchema,
  collabRevisionSummarySchema,
  collabRoomPath,
  type CollabRevisionDetail,
  type CollabRevisionSummary,
} from "./schema.ts";

export interface CollabRevisionApiOptions {
  readonly serviceOrigin: string;
  readonly workspaceId: string;
  readonly roomId: string;
  readonly getToken: () => string | null | Promise<string | null>;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly signal?: AbortSignal | undefined;
}

const revisionsListResponseSchema = z.object({
  revisions: z.array(collabRevisionSummarySchema),
});

const revisionDetailResponseSchema = z.object({
  revision: collabRevisionDetailSchema,
});

const restoreRevisionResponseSchema = z.object({
  revision: collabRevisionSummarySchema,
  markdown: z.string(),
});

/** Lists Description revisions for a room from the API origin. */
export async function listCollabRevisions(
  options: CollabRevisionApiOptions,
): Promise<readonly CollabRevisionSummary[]> {
  const token = await options.getToken();
  const fetcher = options.fetch ?? globalThis.fetch;
  const response = await fetcher(
    `${options.serviceOrigin}${collabRoomPath(options.workspaceId, options.roomId)}/revisions`,
    {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      ...(options.signal !== undefined && { signal: options.signal }),
    },
  );
  if (!response.ok) {
    throw new Error(`Failed to list revisions (${String(response.status)}).`);
  }
  return revisionsListResponseSchema.parse(await response.json()).revisions;
}

/** Reads a single Description revision (including its markdown body) from the API origin. */
export async function getCollabRevision(
  options: CollabRevisionApiOptions & { readonly revisionId: string },
): Promise<CollabRevisionDetail> {
  const token = await options.getToken();
  const fetcher = options.fetch ?? globalThis.fetch;
  const response = await fetcher(
    `${options.serviceOrigin}${collabRoomPath(options.workspaceId, options.roomId)}/revisions/${encodeURIComponent(options.revisionId)}`,
    {
      method: "GET",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      ...(options.signal !== undefined && { signal: options.signal }),
    },
  );
  if (!response.ok) {
    throw new Error(`Failed to read revision (${String(response.status)}).`);
  }
  return revisionDetailResponseSchema.parse(await response.json()).revision;
}

/** Restores a Description revision as a new forward Yjs edit without rewriting history. */
export async function restoreCollabRevision(
  options: CollabRevisionApiOptions & { readonly revisionId: string },
): Promise<{ readonly revision: CollabRevisionSummary; readonly markdown: string }> {
  const token = await options.getToken();
  const fetcher = options.fetch ?? globalThis.fetch;
  const response = await fetcher(
    `${options.serviceOrigin}${collabRoomPath(options.workspaceId, options.roomId)}/revisions/${encodeURIComponent(options.revisionId)}/restore`,
    {
      method: "POST",
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      ...(options.signal !== undefined && { signal: options.signal }),
    },
  );
  if (!response.ok) {
    throw new Error(`Failed to restore revision (${String(response.status)}).`);
  }
  return restoreRevisionResponseSchema.parse(await response.json());
}
