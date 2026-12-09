import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement, ORPCError, os as plain, type Router } from "@orpc/server";
import type { SQL } from "drizzle-orm";

import { SPACES_API_BASE_PATH, spacesContract, type SpacesContract } from "../contract.ts";
import {
  createSpace,
  deleteSpace,
  findSpace,
  listDeletedSpaces,
  listSpaces,
  restoreSpace,
  updateSpace,
  type SpacesDatabase,
} from "../infrastructure/space-store.ts";
import type { SpaceEntitlement } from "./space-entitlement.ts";
import { SPACES_OPENAPI_PATH, spacesOpenAPIDocument } from "./spaces-openapi.ts";

// oRPC implementation of the Space contract (ADR-0044). The API Worker authenticates the Account, applies CORS and
// rate limits, and passes the result in; this module never imports the accounts context.

export interface SpacesContext {
  db: SpacesDatabase;
  /** Account resolved from the Bearer session; undefined answers every call with `UNAUTHORIZED`. */
  accountId: string | undefined;
  entitlement: SpaceEntitlement;
  now: () => number;
  /** SQL predicate that is false while the Account is being deleted, so no Space is created during deletion. */
  accountCanWrite?: (accountId: string) => SQL<boolean>;
}

const os = implement(spacesContract).$context<SpacesContext>();

const requireAccount = plain.$context<SpacesContext>().middleware(({ context, next }) => {
  const { accountId } = context;
  if (!accountId) throw new ORPCError("UNAUTHORIZED", { message: "session_required" });
  return next({ context: { accountId } });
});

const authed = os.use(requireAccount);

export const spacesRouter: Router<SpacesContract, SpacesContext> = os.router({
  create: authed.create.handler(async ({ input, context, errors }) => {
    const { accountId, db, entitlement } = context;
    if (!(await entitlement.allowsWrites(accountId))) throw errors.ENTITLEMENT_REQUIRED();
    const result = await createSpace(db, {
      accountId,
      space: input,
      now: context.now(),
      ...(context.accountCanWrite && { accountCanWrite: context.accountCanWrite(accountId) }),
    });
    if (result.ok) return result.space;
    if (result.reason === "key_taken") throw errors.SPACE_KEY_TAKEN();
    if (result.reason === "limit_reached") throw errors.SPACE_LIMIT_REACHED();
    throw new ORPCError("UNAUTHORIZED", { message: "session_required" });
  }),
  list: authed.list.handler(({ context }) => listSpaces(context.db, context.accountId)),
  get: authed.get.handler(async ({ input, context, errors }) => {
    const space = await findSpace(context.db, context.accountId, input.id);
    if (!space) throw errors.NOT_FOUND();
    return space;
  }),
  update: authed.update.handler(async ({ input, context, errors }) => {
    const { accountId, db, entitlement } = context;
    if (!(await entitlement.allowsWrites(accountId))) throw errors.ENTITLEMENT_REQUIRED();
    const result = await updateSpace(db, {
      accountId,
      update: input,
      now: context.now(),
      ...(context.accountCanWrite && { accountCanWrite: context.accountCanWrite(accountId) }),
    });
    if (result.ok) return result.space;
    switch (result.reason) {
      case "not_found":
        throw errors.NOT_FOUND();
      case "owner_only":
        throw errors.OWNER_ONLY();
      case "version_conflict":
        throw errors.VERSION_CONFLICT({ data: result.latest });
      case "key_taken":
        throw errors.SPACE_KEY_TAKEN();
      case "account_unavailable":
        throw new ORPCError("UNAUTHORIZED", { message: "session_required" });
    }
  }),
  delete: authed.delete.handler(async ({ input, context, errors }) => {
    const { accountId, db, entitlement } = context;
    if (!(await entitlement.allowsWrites(accountId))) throw errors.ENTITLEMENT_REQUIRED();
    const result = await deleteSpace(db, {
      accountId,
      remove: input,
      now: context.now(),
      ...(context.accountCanWrite && { accountCanWrite: context.accountCanWrite(accountId) }),
    });
    if (result.ok) return result.space;
    switch (result.reason) {
      case "not_found":
        throw errors.NOT_FOUND();
      case "owner_only":
        throw errors.OWNER_ONLY();
      case "version_conflict":
        throw errors.VERSION_CONFLICT({ data: result.latest });
      case "account_unavailable":
        throw new ORPCError("UNAUTHORIZED", { message: "session_required" });
    }
  }),
  listDeleted: authed.listDeleted.handler(({ context }) =>
    listDeletedSpaces(context.db, context.accountId, context.now()),
  ),
  restore: authed.restore.handler(async ({ input, context, errors }) => {
    const { accountId, db, entitlement } = context;
    if (!(await entitlement.allowsWrites(accountId))) throw errors.ENTITLEMENT_REQUIRED();
    const result = await restoreSpace(db, {
      accountId,
      spaceId: input.id,
      now: context.now(),
      ...(context.accountCanWrite && { accountCanWrite: context.accountCanWrite(accountId) }),
    });
    if (result.ok) return result.space;
    switch (result.reason) {
      case "not_found":
        throw errors.NOT_FOUND();
      case "owner_only":
        throw errors.OWNER_ONLY();
      case "restore_expired":
        throw errors.RESTORE_EXPIRED();
      case "limit_reached":
        throw errors.SPACE_LIMIT_REACHED();
      case "account_unavailable":
        throw new ORPCError("UNAUTHORIZED", { message: "session_required" });
    }
  }),
});

const handler = new OpenAPIHandler(spacesRouter);

// The OpenAPI document is not part of the client contract; it is served by its own handler, tried first so the static
// path wins over `GET /spaces/{id}`.
const documentHandler = new OpenAPIHandler({
  openapi: plain
    .$context<SpacesContext>()
    .use(requireAccount)
    .route({ method: "GET", path: SPACES_OPENAPI_PATH })
    .handler(() => spacesOpenAPIDocument()),
});

/** Serves one Space API request, or returns undefined when no Space route matches so the caller can answer 404. */
export async function handleSpacesRequest(
  request: Request,
  context: SpacesContext,
): Promise<Response | undefined> {
  const options = { prefix: SPACES_API_BASE_PATH, context } as const;
  const document = await documentHandler.handle(request, options);
  if (document.matched) return document.response;
  const { matched, response } = await handler.handle(request, options);
  return matched ? response : undefined;
}
