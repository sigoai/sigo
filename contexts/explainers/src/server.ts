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
  type ExplainerVersion,
  type ExplainerVersionKey,
  type PublishExplainer,
} from "./contract.ts";
import { externalExplainerResource } from "./publish-html.ts";

export { ExplainerKernel, type ExplainerContent } from "./store.ts";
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
}

interface ExplainerApi {
  list(): Promise<ExplainerResult<ExplainerList>>;
  publish(input: ValidatedPublication): Promise<ExplainerResult<ExplainerVersionKey>>;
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
export { handleFollowUpRequest } from "./follow-up-api.ts";

export type { ExplainerShareProjection } from "./share-store.ts";
