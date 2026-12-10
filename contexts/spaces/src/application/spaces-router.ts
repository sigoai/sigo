import { OpenAPIHandler } from "@orpc/openapi/fetch";
import {
  implement,
  ORPCError,
  os as plain,
  type ORPCErrorConstructorMap,
  type Router,
} from "@orpc/server";
import type { SQL } from "drizzle-orm";

import {
  SPACES_API_BASE_PATH,
  spacesContract,
  type SpaceErrorMap,
  type SpacesContract,
} from "../contract.ts";
import {
  acceptInvitation,
  createInvitations,
  declineInvitation,
  listPendingInvitations,
  previewInvitation,
  resendInvitation,
  revokeInvitation,
  type InvitationStoreRefusal,
  type SendInvitationEmail,
} from "../infrastructure/invitation-store.ts";
import { listSpaceMembers, type MemberProfiles } from "../infrastructure/member-store.ts";
import {
  deleteSpace,
  listDeletedSpaces,
  restoreSpace,
} from "../infrastructure/space-deletion-store.ts";
import {
  findSpace,
  listSpaces,
  type SpaceRefusal,
  type SpacesDatabase,
} from "../infrastructure/space-queries.ts";
import { createSpace, updateSpace } from "../infrastructure/space-store.ts";
import type { SpaceEntitlement } from "./space-entitlement.ts";
import { SPACES_OPENAPI_PATH, spacesOpenAPIDocument } from "./spaces-openapi.ts";

// oRPC implementation of the Space contract (ADR-0044). The API Worker authenticates the Account, applies CORS and
// rate limits, and passes the result in; this module never imports the accounts context.

export interface SpacesContext {
  db: SpacesDatabase;
  /** Account resolved from the Bearer session; undefined answers authenticated calls with `UNAUTHORIZED`. */
  accountId: string | undefined;
  entitlement: SpaceEntitlement;
  /** Names and emails of Accounts for member lists, served by the Accounts context. */
  memberProfiles: MemberProfiles;
  /** Sends a Space invitation email through the Notifications context; injected by the API Worker. */
  sendInvitationEmail: SendInvitationEmail;
  now: () => number;
  /** SQL predicate that is false while the Account is being deleted, so no Space write lands during deletion. */
  accountNotDeleting: (accountId: string) => SQL<boolean>;
}

const os = implement(spacesContract).$context<SpacesContext>();

function sessionRequired() {
  return new ORPCError("UNAUTHORIZED", { message: "session_required" });
}

const requireAccount = plain.$context<SpacesContext>().middleware(({ context, next }) => {
  const { accountId } = context;
  if (!accountId) throw sessionRequired();
  return next({ context: { accountId } });
});

const authed = os.use(requireAccount);

/** Writes ask the entitlement first, then run with one `WriteContext` (who, when, and the Account deletion guard). */
const writer = authed.use(async ({ context, next, errors }) => {
  const { accountId } = context;
  if (!(await context.entitlement.allowsWrites(accountId))) throw errors.ENTITLEMENT_REQUIRED();
  return next({
    context: {
      write: {
        accountId,
        now: context.now(),
        accountNotDeleting: context.accountNotDeleting(accountId),
      },
    },
  });
});

/** The one place a store refusal becomes a Space error. */
function refusalError(
  refusal: SpaceRefusal | InvitationStoreRefusal,
  errors: ORPCErrorConstructorMap<SpaceErrorMap>,
) {
  switch (refusal.reason) {
    case "not_found":
      return errors.NOT_FOUND();
    case "owner_only":
      return errors.OWNER_ONLY();
    case "guest_read_only":
      return errors.GUEST_READ_ONLY();
    case "version_conflict":
      return errors.VERSION_CONFLICT({ data: refusal.latest });
    case "key_taken":
      return errors.SPACE_KEY_TAKEN();
    case "limit_reached":
      return errors.SPACE_LIMIT_REACHED();
    case "member_limit_reached":
      return errors.SPACE_MEMBER_LIMIT_REACHED();
    case "join_limit_reached":
      return errors.JOIN_LIMIT_REACHED();
    case "restore_expired":
      return errors.RESTORE_EXPIRED();
    case "invitation_expired":
      return errors.INVITATION_EXPIRED();
    case "invitation_revoked":
      return errors.INVITATION_REVOKED();
    case "invitation_already_accepted":
      return errors.INVITATION_ALREADY_ACCEPTED();
    case "invitation_rate_limited":
      return errors.INVITATION_RATE_LIMITED();
    case "account_deleting":
      // The session belongs to an Account that is going away; answer as if it had already gone.
      return sessionRequired();
  }
}

function settle<T>(
  result: { readonly ok: true; readonly space: T } | SpaceRefusal,
  errors: ORPCErrorConstructorMap<SpaceErrorMap>,
): T {
  if (result.ok) return result.space;
  throw refusalError(result, errors);
}

export const spacesRouter: Router<SpacesContract, SpacesContext> = os.router({
  create: writer.create.handler(async ({ input, context, errors }) =>
    settle(await createSpace(context.db, context.write, input), errors),
  ),
  list: authed.list.handler(({ context }) => listSpaces(context.db, context.accountId)),
  get: authed.get.handler(async ({ input, context, errors }) => {
    const space = await findSpace(context.db, context.accountId, input.id);
    if (!space) throw errors.NOT_FOUND();
    return space;
  }),
  update: writer.update.handler(async ({ input, context, errors }) =>
    settle(await updateSpace(context.db, context.write, input), errors),
  ),
  delete: writer.delete.handler(async ({ input, context, errors }) =>
    settle(await deleteSpace(context.db, context.write, input), errors),
  ),
  listDeleted: authed.listDeleted.handler(({ context }) =>
    listDeletedSpaces(context.db, context.accountId, context.now()),
  ),
  restore: writer.restore.handler(async ({ input, context, errors }) =>
    settle(await restoreSpace(context.db, context.write, input.id), errors),
  ),
  members: {
    list: authed.members.list.handler(async ({ input, context, errors }) => {
      const members = await listSpaceMembers(
        context.db,
        context.memberProfiles,
        context.accountId,
        input.id,
      );
      if (!members) throw errors.NOT_FOUND();
      return members;
    }),
  },
  invitations: {
    create: writer.invitations.create.handler(async ({ input, context, errors }) => {
      const result = await createInvitations(
        context.db,
        {
          memberProfiles: context.memberProfiles,
          sendInvitationEmail: context.sendInvitationEmail,
          entitlement: context.entitlement,
        },
        context.write,
        input,
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.output;
    }),
    list: authed.invitations.list.handler(async ({ input, context, errors }) => {
      const result = await listPendingInvitations(
        context.db,
        context.memberProfiles,
        context.accountId,
        input.id,
        context.now(),
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.invitations;
    }),
    revoke: writer.invitations.revoke.handler(async ({ input, context, errors }) => {
      const result = await revokeInvitation(context.db, context.write, input);
      if (!result.ok) throw refusalError(result, errors);
      return result.revoked;
    }),
    resend: writer.invitations.resend.handler(async ({ input, context, errors }) => {
      const result = await resendInvitation(
        context.db,
        {
          memberProfiles: context.memberProfiles,
          sendInvitationEmail: context.sendInvitationEmail,
          entitlement: context.entitlement,
        },
        context.write,
        input,
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.invitation;
    }),
    // Public by secret token (no sign-in required, ADR-0052).
    preview: os.invitations.preview.handler(({ input, context }) =>
      previewInvitation(
        context.db,
        { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
        input.token,
        context.accountId,
        context.now(),
      ),
    ),
    accept: writer.invitations.accept.handler(async ({ input, context, errors }) => {
      const result = await acceptInvitation(
        context.db,
        { memberProfiles: context.memberProfiles, entitlement: context.entitlement },
        context.write,
        input,
      );
      if (!result.ok) throw refusalError(result, errors);
      return result.output;
    }),
    decline: authed.invitations.decline.handler(async ({ input, context, errors }) => {
      const result = await declineInvitation(
        context.db,
        context.memberProfiles,
        {
          accountId: context.accountId,
          now: context.now(),
          accountNotDeleting: context.accountNotDeleting(context.accountId),
        },
        input,
      );
      if (!result.ok) throw refusalError(result, errors);
      return { declined: true as const };
    }),
  },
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
