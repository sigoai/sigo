import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement, ORPCError } from "@orpc/server";

import {
  EXPLAINERS_PATH,
  explainersContract,
  MAX_EXPLAINER_HTML_BYTES,
  type ExplainerErrorCode,
  type ExplainerHistory,
  type ExplainerSummary,
  type RecoverExplainer,
  type RestoreExplainerVersion,
  type ExplainerList,
  type ExplainerPublishReceipt,
  type ExplainerSearchResult,
  type ExplainerThumbnail,
  type ExplainerThumbnailInput,
  type ExplainerVersion,
  type ExplainerVersionKey,
  type PublishExplainer,
} from "./contract.ts";
import { externalExplainerResource } from "./publish-html.ts";

export type { ExplainerRenderer } from "./store-preview.ts";
export { ExplainerKernel } from "./store.ts";
export type { ExplainerContent } from "./store-publication.ts";
export {
  explainerInitialSyncEvents,
  explainerSyncRouter,
  type ExplainerSyncContext,
} from "./sync-router.ts";

export type ExplainerResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: ExplainerErrorCode; resource?: string };

export interface ValidatedPublication extends Omit<PublishExplainer, "sourceNote" | "html"> {
  sourceNote: string;
  html: ArrayBuffer;
  retainComputerOrigin?: boolean;
}

interface ExplainerApi {
  list(): Promise<ExplainerResult<ExplainerList>>;
  publish(input: ValidatedPublication): Promise<ExplainerResult<ExplainerPublishReceipt>>;
  search(query: string): Promise<ExplainerResult<ExplainerSearchResult>>;
  thumbnail(input: ExplainerThumbnailInput): Promise<ExplainerResult<ExplainerThumbnail>>;
  version(key: ExplainerVersionKey): Promise<ExplainerResult<ExplainerVersion>>;
  recordUse(id: string): Promise<ExplainerResult<ExplainerSummary>>;
  delete(id: string): Promise<ExplainerResult<ExplainerSummary>>;
  recover(input: RecoverExplainer): Promise<ExplainerResult<ExplainerSummary>>;
  history(id: string): Promise<ExplainerResult<ExplainerHistory>>;
  restoreVersion(input: RestoreExplainerVersion): Promise<ExplainerResult<ExplainerVersionKey>>;
}

const os = implement(explainersContract).$context<ExplainerApi>();
const router = os.router({
  list: os.list.handler(async ({ context, errors }) => {
    const result = await context.list();
    if (!result.ok) throw errors[result.code]();
    return result.value;
  }),
  publish: os.publish.handler(async ({ input, context, errors }) => {
    const sourceNote = input.sourceNote?.trim();
    if (!sourceNote) throw errors.SOURCE_NOTE_REQUIRED();
    if (sourceNote.length > 4000) throw errors.SOURCE_NOTE_TOO_LONG();
    const html = new TextEncoder().encode(input.html);
    if (html.byteLength > MAX_EXPLAINER_HTML_BYTES) throw errors.HTML_TOO_LARGE();
    const external = externalExplainerResource(input.html);
    if (external)
      throw errors.EXTERNAL_RESOURCE({
        message: `Embed the resource in the HTML: ${external.slice(0, 512)}`,
      });
    const result = await context.publish({
      ...input,
      html: new Uint8Array(html).buffer,
      sourceNote,
    });
    if (!result.ok) throw errors[result.code]();
    return result.value;
  }),
  search: os.search.handler(async ({ input, context, errors }) => {
    const result = await context.search(input.q);
    if (!result.ok) throw errors[result.code]();
    return result.value;
  }),
  thumbnail: os.thumbnail.handler(async ({ input, context, errors }) => {
    const result = await context.thumbnail(input);
    if (!result.ok) throw errors[result.code]();
    return result.value;
  }),
  open: os.open.handler(async ({ input, context, errors }) => {
    const result = await context.recordUse(input.id);
    if (!result.ok) throw errors[result.code]();
    return result.value;
  }),
  delete: os.delete.handler(async ({ input, context, errors }) => {
    const result = await context.delete(input.id);
    if (!result.ok) throw errors[result.code]();
    return result.value;
  }),
  recover: os.recover.handler(async ({ input, context, errors }) => {
    const result = await context.recover(input);
    if (!result.ok) throw errors[result.code]();
    return result.value;
  }),
  history: os.history.handler(async ({ input, context, errors }) => {
    const result = await context.history(input.id);
    if (!result.ok) throw errors[result.code]();
    return result.value;
  }),
  restoreVersion: os.restoreVersion.handler(async ({ input, context, errors }) => {
    const result = await context.restoreVersion(input);
    if (!result.ok) throw errors[result.code]();
    return result.value;
  }),
  version: os.version.handler(async ({ input, context, errors }) => {
    const result = await context.version(input);
    if (!result.ok) throw errors[result.code]();
    return result.value;
  }),
});
const handler = new OpenAPIHandler(router);

export async function handleExplainersRequest(
  request: Request,
  context: ExplainerApi,
): Promise<Response> {
  const { matched, response } = await handler.handle(request, { prefix: EXPLAINERS_PATH, context });
  if (matched) return response;
  const error = new ORPCError("NOT_FOUND");
  return Response.json(error.toJSON(), { status: error.status });
}
export { handleFollowUpRequest, type FollowUpWriteMode } from "./follow-up-api.ts";

export type { ExplainerShareProjection } from "./share-store.ts";

export type { PublicExplainerCopy } from "./public-link-contract.ts";

export type { ExplainerWorkspaceCopy } from "./store-workspace-copy.ts";
export { encodeThumbnail, extractExplainerText } from "./store-preview.ts";
export { explainerSearchTerms, searchExplainerIndex } from "./store-search.ts";
export {
  followUpClaimSchema,
  followUpDeliveryScopeSchema,
  followUpOutcomeSchema,
  type FollowUpClaim,
  type FollowUpDeliveryScope,
  type FollowUpJob,
  type FollowUpOutcome,
} from "./follow-up-delivery-contract.ts";
