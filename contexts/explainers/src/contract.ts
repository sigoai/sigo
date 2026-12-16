import {
  oc,
  type ContractProcedure,
  type ErrorMapItem,
  type Meta,
  type Schema,
} from "@orpc/contract";
import { z } from "zod";

export const EXPLAINERS_PATH = "/v1/explainers";
export const EXPLAINER_COLLECTION = "explainers";
export const MAX_EXPLAINER_HTML_BYTES: number = 16 * 1024 * 1024;

export type ExplainerSummary = {
  id: string;
  title: string;
  version: number;
  createdAt: number;
  updatedAt: number;
};

export const explainerSummarySchema: z.ZodType<ExplainerSummary, ExplainerSummary> = z.object({
  id: z.uuid(),
  title: z.string(),
  version: z.number().int().positive(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
});

export interface PublishExplainer {
  publishId?: string | undefined;
  id?: string | undefined;
  title: string;
  html: string;
  sourceNote?: string | undefined;
}

const publishSchema: z.ZodType<PublishExplainer, PublishExplainer> = z.object({
  publishId: z.uuid().optional(),
  id: z.uuid().optional(),
  title: z.string().trim().min(1).max(240),
  html: z.string().min(1),
  sourceNote: z.string().optional(),
});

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
}

export const explainerVersionSchema: z.ZodType<ExplainerVersion, ExplainerVersion> = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  title: z.string(),
  bytes: z.number().int().nonnegative(),
  publishedAt: z.number().int().nonnegative(),
  html: z.string(),
  sourceNote: z.string(),
});

export type ExplainerErrorCode =
  | "NOT_FOUND"
  | "PUBLISH_ID_CONFLICT"
  | "SOURCE_NOTE_REQUIRED"
  | "SOURCE_NOTE_TOO_LONG"
  | "HTML_TOO_LARGE"
  | "EXTERNAL_RESOURCE"
  | "STORAGE_UNAVAILABLE";

const errors: Record<ExplainerErrorCode, { status: number; message: string }> = {
  NOT_FOUND: { status: 404, message: "Explainer not found" },
  PUBLISH_ID_CONFLICT: { status: 409, message: "This publish ID was used with different content" },
  SOURCE_NOTE_REQUIRED: { status: 400, message: "A source note is required" },
  SOURCE_NOTE_TOO_LONG: { status: 400, message: "The source note must be at most 4000 characters" },
  HTML_TOO_LARGE: { status: 413, message: "HTML must be at most 16 MiB (16,777,216 bytes)" },
  EXTERNAL_RESOURCE: { status: 400, message: "HTML must contain its resources" },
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
  publish: Procedure<typeof publishSchema, typeof explainerVersionKeySchema>;
  version: Procedure<typeof versionRouteSchema, typeof explainerVersionSchema>;
};

const api = oc.errors(errors);
export const explainersContract: ExplainersContract = {
  list: api.route({ method: "GET", path: "/" }).output(explainerListSchema),
  publish: api
    .route({ method: "POST", path: "/", successStatus: 201 })
    .input(publishSchema)
    .output(explainerVersionKeySchema),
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
  FOLLOW_UPS_PATH_PATTERN,
  followUpListSchema,
  followUpSchema,
  type FollowUp,
  type FollowUpIntent,
  type FollowUpList,
  type FollowUpResult,
  type SignedFollowUp,
  type WithdrawFollowUp,
} from "./follow-up-contract.ts";
export {
  followUpHash,
  followUpSigningBytes,
  normalizeFollowUpSignature,
} from "./follow-up-proof.ts";
