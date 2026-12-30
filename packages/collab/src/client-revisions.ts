// Document revision requests share a versioned HTTP contract.
import { z } from "zod";

import {
  collabRevisionDetailSchema,
  collabRevisionSummarySchema,
  collabRoomPath,
  type CollabRevisionDetail,
  type CollabRevisionPage,
  type CollabRevisionSummary,
  COLLAB_CONTRACT_HEADER,
  COLLAB_CONTRACT_VERSION,
} from "./schema.ts";

export interface CollabRevisionApiOptions {
  readonly serviceOrigin: string;
  readonly workspaceId: string;
  readonly recoveryGeneration?: number;
  readonly roomId: string;
  readonly getToken: () => string | null | Promise<string | null>;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly signal?: AbortSignal | undefined;
}

const pageSchema = z.object({
  revisions: z.array(collabRevisionSummarySchema),
  nextCursor: z.number().int().positive().nullable(),
});
const detailSchema = z.object({ revision: collabRevisionDetailSchema });
const restoreSchema = z.object({
  revision: collabRevisionSummarySchema.nullable(),
  undoRevisionId: z.string().nullable(),
});
const upgradeSchema = z.object({
  type: z.literal("upgrade_required"),
  requiredVersion: z.number().int().positive(),
});

export class CollabRevisionError extends Error {
  readonly status: number;
  readonly requiredVersion: number | undefined;

  constructor(status: number, requiredVersion?: number) {
    super(
      status === 426
        ? "Update Sigo to see earlier versions."
        : `Could not access earlier versions (${String(status)}). Try again.`,
    );
    this.status = status;
    this.requiredVersion = requiredVersion;
  }
}

async function requestRevision(
  options: CollabRevisionApiOptions,
  suffix: string,
  method: "GET" | "POST",
  body?: { name: string },
): Promise<unknown> {
  const token = await options.getToken();
  const fetcher = options.fetch ?? globalThis.fetch;
  const response = await fetcher(
    `${options.serviceOrigin}${collabRoomPath(options.workspaceId, options.roomId)}/revisions${suffix}`,
    {
      method,
      ...(body && { body: JSON.stringify(body) }),
      headers: {
        ...(body && { "Content-Type": "application/json" }),
        "x-sigo-recovery-generation": String(options.recoveryGeneration ?? 1),
        [COLLAB_CONTRACT_HEADER]: String(COLLAB_CONTRACT_VERSION),
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      ...(options.signal !== undefined && { signal: options.signal }),
    },
  );
  if (!response.ok) {
    const upgrade =
      response.status === 426
        ? upgradeSchema.safeParse(await response.json().catch(() => null))
        : undefined;
    throw new CollabRevisionError(response.status, upgrade?.data?.requiredVersion);
  }
  return response.json();
}

export async function listCollabRevisions(
  options: CollabRevisionApiOptions & { readonly before?: number },
): Promise<CollabRevisionPage> {
  const query = options.before === undefined ? "" : `?before=${String(options.before)}`;
  return pageSchema.parse(await requestRevision(options, query, "GET"));
}

export async function getCollabRevision(
  options: CollabRevisionApiOptions & { readonly revisionId: string },
): Promise<CollabRevisionDetail> {
  return detailSchema.parse(
    await requestRevision(options, `/${encodeURIComponent(options.revisionId)}`, "GET"),
  ).revision;
}

export async function nameCollabRevision(
  options: CollabRevisionApiOptions & { readonly revisionId: string | null; readonly name: string },
): Promise<CollabRevisionSummary> {
  const id = encodeURIComponent(options.revisionId ?? "now");
  return z
    .object({ revision: collabRevisionSummarySchema })
    .parse(await requestRevision(options, `/${id}/name`, "POST", { name: options.name })).revision;
}

export async function restoreCollabRevision(
  options: CollabRevisionApiOptions & { readonly revisionId: string },
): Promise<{ revision: CollabRevisionSummary | null; undoRevisionId: string | null }> {
  return restoreSchema.parse(
    await requestRevision(options, `/${encodeURIComponent(options.revisionId)}/restore`, "POST"),
  );
}
