import {
  oc,
  type ContractProcedure,
  type ErrorMapItem,
  type Meta,
  type Schema,
} from "@orpc/contract";
import { z } from "zod";

import {
  explainerCommitSchema,
  explainerOriginSchema,
  type ExplainerOrigin,
} from "./origin-contract.ts";
import {
  explainerPublishReceiptSchema,
  explainerSearchInputSchema,
  explainerSearchResultSchema,
  explainerThumbnailInputSchema,
  explainerThumbnailSchema,
} from "./search-contract.ts";
import {
  explainerSourceComparisonSchema,
  type ExplainerSourceComparison,
} from "./source-comparison-contract.ts";

export * from "./agent-access-contract.ts";
export * from "./search-contract.ts";
export * from "./source-comparison-contract.ts";
export {
  explainerCommitSchema,
  explainerOriginSchema,
  explainerSourcePathSchema,
  type ExplainerOrigin,
} from "./origin-contract.ts";

export const EXPLAINERS_PATH = "/v1/explainers";
export const EXPLAINER_COLLECTION = "explainers";
export const EXPLAINER_RETENTION_MS: number = 30 * 24 * 60 * 60 * 1000;
export const MAX_EXPLAINER_HTML_BYTES: number = 16 * 1024 * 1024;

const publicationTerminalSchema = z.object({
  environmentId: z.string().min(1).max(256),
  coreId: z.string().min(1).max(256),
  address: z.string().min(1).max(256),
});

export type ExplainerSummary = {
  id: string;
  title: string;
  version: number;
  thumbnail?: number | undefined;
  publicationTerminal?: { environmentId: string; coreId: string; address: string } | undefined;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number | undefined;
  deletedAt?: number | null | undefined;
};

export const explainerSummarySchema: z.ZodType<ExplainerSummary, ExplainerSummary> = z.object({
  id: z.uuid(),
  title: z.string(),
  version: z.number().int().positive(),
  thumbnail: z.union([z.literal(0), z.literal(1)]).optional(),
  publicationTerminal: publicationTerminalSchema.optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  lastUsedAt: z.number().int().nonnegative().optional(),
  deletedAt: z.number().int().nonnegative().nullable().optional(),
});

export interface PublishExplainer {
  publishId?: string | undefined;
  id?: string | undefined;
  title: string;
  html: string;
  sourceNote?: string | undefined;
  reason?: string | undefined;
  origin?: ExplainerOrigin | undefined;
  fileKey?: string | undefined;
}

const publishSchema: z.ZodType<PublishExplainer, PublishExplainer> = z
  .object({
    publishId: z.uuid().optional(),
    id: z.uuid().optional(),
    title: z.string().trim().min(1).max(240),
    html: z.string().min(1),
    sourceNote: z.string().optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    origin: explainerOriginSchema.optional(),
    fileKey: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
  })
  .refine(
    ({ origin, fileKey }) =>
      !fileKey || Boolean(origin?.environmentId && origin.terminal && origin.conversation),
  );

export interface ExplainerVersionKey {
  id: string;
  version: number;
}

export const explainerVersionKeySchema: z.ZodType<ExplainerVersionKey, ExplainerVersionKey> =
  z.object({ id: z.uuid(), version: z.number().int().positive() });

const versionRouteSchema: z.ZodType<ExplainerVersionKey, { id: string; version: unknown }> =
  z.object({ id: z.uuid(), version: z.coerce.number().int().positive() });

export interface ExplainerVersion extends ExplainerVersionKey {
  title: string;
  bytes: number;
  publishedAt: number;
  html: string;
  sourceNote: string;
  origin?: ExplainerOrigin | undefined;
  sourceComparison?: ExplainerSourceComparison | undefined;
  checkedAt?: number | undefined;
  checkedCommit?: string | undefined;
}

export const explainerVersionSchema: z.ZodType<ExplainerVersion, ExplainerVersion> = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  title: z.string(),
  bytes: z.number().int().nonnegative(),
  publishedAt: z.number().int().nonnegative(),
  html: z.string(),
  sourceNote: z.string(),
  origin: explainerOriginSchema.optional(),
  sourceComparison: explainerSourceComparisonSchema.optional(),
  checkedAt: z.number().int().nonnegative().optional(),
  checkedCommit: explainerCommitSchema.optional(),
});

export interface RecoverExplainer {
  id: string;
  deletedAt: number;
}

const recoverRouteSchema: z.ZodType<RecoverExplainer> = z.object({
  id: z.uuid(),
  deletedAt: z.number().int().nonnegative(),
});

const idRouteSchema: z.ZodType<{ id: string }> = z.object({ id: z.uuid() });

export type ExplainerHistoryDays = 7 | 90 | null;

export interface ExplainerHistory {
  days: ExplainerHistoryDays;
  hidden: number;
  versions: { version: number; publishedAt: number; reason: string }[];
}

export const explainerHistorySchema: z.ZodType<ExplainerHistory> = z.object({
  days: z.union([z.literal(7), z.literal(90), z.null()]),
  hidden: z.number().int().nonnegative(),
  versions: z.array(
    z.object({
      version: z.number().int().positive(),
      publishedAt: z.number().int().nonnegative(),
      reason: z.string(),
    }),
  ),
});

export interface RestoreExplainerVersion extends ExplainerVersionKey {
  latestVersion: number;
}

const restoreVersionSchema: z.ZodType<
  RestoreExplainerVersion,
  { id: string; version: unknown; latestVersion: number }
> = z.object({
  id: z.uuid(),
  version: z.coerce.number().int().positive(),
  latestVersion: z.number().int().positive(),
});

export type ExplainerErrorCode =
  | "NOT_FOUND"
  | "PUBLIC_REVIEW_BLOCKED"
  | "VERSION_CONFLICT"
  | "DELETION_CONFLICT"
  | "PUBLISH_ID_CONFLICT"
  | "SOURCE_NOTE_REQUIRED"
  | "SOURCE_NOTE_TOO_LONG"
  | "HTML_TOO_LARGE"
  | "EXTERNAL_RESOURCE"
  | "STORAGE_LIMIT_REACHED"
  | "STORAGE_UNAVAILABLE"
  | "PUBLIC_LINK_REMOVED";

const errors: Record<ExplainerErrorCode, { status: number; message: string }> = {
  NOT_FOUND: { status: 404, message: "Explainer not found" },
  DELETION_CONFLICT: { status: 409, message: "The Explainer deletion changed" },
  PUBLIC_REVIEW_BLOCKED: {
    status: 422,
    message: "Remove secrets before making this Explainer public",
  },
  PUBLIC_LINK_REMOVED: { status: 409, message: "Sigo turned off this public link" },
  VERSION_CONFLICT: { status: 409, message: "The latest Explainer version changed" },
  PUBLISH_ID_CONFLICT: { status: 409, message: "This publish ID was used with different content" },
  SOURCE_NOTE_REQUIRED: { status: 400, message: "A source note is required" },
  SOURCE_NOTE_TOO_LONG: { status: 400, message: "The source note must be at most 4000 characters" },
  HTML_TOO_LARGE: { status: 413, message: "HTML must be at most 16 MiB (16,777,216 bytes)" },
  EXTERNAL_RESOURCE: { status: 400, message: "HTML must contain its resources" },
  STORAGE_LIMIT_REACHED: { status: 409, message: "Explainer storage limit reached" },
  STORAGE_UNAVAILABLE: { status: 503, message: "Explainer storage is unavailable" },
};

export interface ExplainerList {
  items: ExplainerSummary[];
  bytes: number;
}

export const explainerListSchema: z.ZodType<ExplainerList, ExplainerList> = z.object({
  items: z.array(explainerSummarySchema),
  bytes: z.number().int().nonnegative(),
});

export const EXPLAINER_SYNC_PROTOCOL = "sigo.explainers.v1";
export const EXPLAINER_AVAILABILITY_PATH = "/v1/explainers/availability";
export const EXPLAINER_SYNC_PATH = "/v1/explainers/sync";

type Procedure<
  Input extends Schema<unknown, unknown>,
  Output extends Schema<unknown, unknown>,
> = ContractProcedure<
  Input,
  Output,
  Record<ExplainerErrorCode, ErrorMapItem<Schema<unknown, unknown>>>,
  Meta
>;

export type ExplainersContract = {
  list: Procedure<Schema<unknown, unknown>, typeof explainerListSchema>;
  publish: Procedure<typeof publishSchema, typeof explainerPublishReceiptSchema>;
  search: Procedure<typeof explainerSearchInputSchema, typeof explainerSearchResultSchema>;
  thumbnail: Procedure<typeof explainerThumbnailInputSchema, typeof explainerThumbnailSchema>;
  version: Procedure<typeof versionRouteSchema, typeof explainerVersionSchema>;
  open: Procedure<typeof idRouteSchema, typeof explainerSummarySchema>;
  delete: Procedure<typeof idRouteSchema, typeof explainerSummarySchema>;
  recover: Procedure<typeof recoverRouteSchema, typeof explainerSummarySchema>;
  history: Procedure<typeof idRouteSchema, typeof explainerHistorySchema>;
  restoreVersion: Procedure<typeof restoreVersionSchema, typeof explainerVersionKeySchema>;
};

const api = oc.errors(errors);
export const explainersContract: ExplainersContract = {
  list: api.route({ method: "GET", path: "/" }).output(explainerListSchema),
  publish: api
    .route({ method: "POST", path: "/", successStatus: 201 })
    .input(publishSchema)
    .output(explainerPublishReceiptSchema),
  open: api
    .route({ method: "POST", path: "/{id}/open" })
    .input(idRouteSchema)
    .output(explainerSummarySchema),
  delete: api
    .route({ method: "DELETE", path: "/{id}" })
    .input(idRouteSchema)
    .output(explainerSummarySchema),
  recover: api
    .route({ method: "POST", path: "/{id}/restore" })
    .input(recoverRouteSchema)
    .output(explainerSummarySchema),
  history: api
    .route({ method: "GET", path: "/{id}/history" })
    .input(idRouteSchema)
    .output(explainerHistorySchema),
  restoreVersion: api
    .route({ method: "POST", path: "/{id}/versions/{version}/restore", successStatus: 201 })
    .input(restoreVersionSchema)
    .output(explainerVersionKeySchema),
  search: api
    .route({ method: "GET", path: "/search" })
    .input(explainerSearchInputSchema)
    .output(explainerSearchResultSchema),
  thumbnail: api
    .route({ method: "GET", path: "/{id}/versions/{version}/thumbnail" })
    .input(explainerThumbnailInputSchema)
    .output(explainerThumbnailSchema),
  version: api
    .route({ method: "GET", path: "/{id}/versions/{version}" })
    .input(versionRouteSchema)
    .output(explainerVersionSchema),
};

export function isExplainersPath(pathname: string): boolean {
  return pathname === EXPLAINERS_PATH || pathname.startsWith(EXPLAINERS_PATH + "/");
}

export {
  selectionAnchorSchema,
  selectionLocationSchema,
  selectionPageSchema,
  selectionRectSchema,
  type SelectionAnchor,
  type SelectionLocation,
  type SelectionPage,
  type SelectionRect,
} from "./selection-contract.ts";
export {
  EXPLAINER_FOLLOW_UP_INBOX_COLLECTION,
  FOLLOW_UPS_PATH_PATTERN,
  explainerFollowUpInboxItemSchema,
  followUpChoicesSchema,
  followUpListSchema,
  followUpResponderProbePath,
  followUpResponderProbeRequestSchema,
  followUpResponderProbeResponseSchema,
  followUpResponderSchema,
  followUpSchema,
  followUpTurnSchema,
  type ExplainerFollowUpInboxItem,
  type FollowUp,
  type FollowUpAuthorizationRequest,
  type FollowUpAuthorizationResponse,
  type FollowUpIntent,
  type FollowUpLaunch,
  type FollowUpLaunchSource,
  type FollowUpResponder,
  type FollowUpResponderProbeRequest,
  type FollowUpResponderProbeResponse,
  type FollowUpTurn,
  followUpAuthorizationPath,
  followUpAuthorizationRequestSchema,
  followUpAuthorizationResponseSchema,
  followUpLaunchSchema,
  followUpLaunchSource,
  type FollowUpList,
  type FollowUpResult,
  type ReadFollowUp,
  type SignedFollowUp,
  type WithdrawFollowUp,
} from "./follow-up-contract.ts";
export {
  followUpHash,
  followUpSigningBytes,
  followUpAuthorizationBytes,
  normalizeFollowUpSignature,
} from "./follow-up-proof.ts";

export * from "./share-contract.ts";

export * from "./follow-up-comment-contract.ts";
export * from "./comment-contract.ts";
export * from "./public-link-contract.ts";
export * from "./public-report-contract.ts";
export { EXPLAINER_READER_HASH } from "./reader-bridge.ts";

export * from "./mention-contract.ts";
