import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { implement, os as plain, type Router } from "@orpc/server";

import {
  WORKSPACES_API_BASE_PATH,
  workspacesContract,
  type WorkspacesContract,
} from "../contract.ts";
import { sessionRequired, type WorkspacesContext } from "./router-context.ts";
import { inboxAndTransferRoutes } from "./router-inbox-transfer-routes.ts";
import { invitationRoutes } from "./router-invitation-routes.ts";
import { inviteLinkRoutes } from "./router-invite-link-routes.ts";
import { larkRoutes } from "./router-lark-routes.ts";
import { memberRoutes } from "./router-member-routes.ts";
import { workspaceLifecycleRoutes } from "./router-workspace-routes.ts";
import { WORKSPACES_OPENAPI_PATH, workspacesOpenAPIDocument } from "./workspaces-openapi.ts";

// oRPC implementation of the Workspace contract (ADR-0044). The API Worker authenticates the Account, applies CORS and
// rate limits, and passes the result in; this module never imports the accounts context.
//
// Route groups live beside this file: lifecycle (router-workspace-routes.ts), members
// (router-member-routes.ts), invitations (router-invitation-routes.ts), Invite links and Access
// requests (router-invite-link-routes.ts), and Inbox with ownership transfer
// (router-inbox-transfer-routes.ts). Shared context and refusal mapping are in router-context.ts.

export type { WorkspacesContext } from "./router-context.ts";

const os = implement(workspacesContract).$context<WorkspacesContext>();

export const workspacesRouter: Router<WorkspacesContract, WorkspacesContext> = os.router({
  lark: larkRoutes,
  ...workspaceLifecycleRoutes,
  ...memberRoutes,
  ...invitationRoutes,
  ...inviteLinkRoutes,
  ...inboxAndTransferRoutes,
});

const handler = new OpenAPIHandler(workspacesRouter);

// The OpenAPI document is not part of the client contract; it is served by its own handler, tried first so the static
// path wins over `GET /workspaces/{id}`.
const documentHandler = new OpenAPIHandler({
  openapi: plain
    .$context<WorkspacesContext>()
    .use(
      plain.$context<WorkspacesContext>().middleware(({ context, next }) => {
        if (!context.accountId) throw sessionRequired();
        return next({ context: { accountId: context.accountId } });
      }),
    )
    .route({ method: "GET", path: WORKSPACES_OPENAPI_PATH })
    .handler(() => workspacesOpenAPIDocument()),
});

/** Serves one Workspace API request, or returns undefined when no Workspace route matches so the caller can answer 404. */
export async function handleWorkspacesRequest(
  request: Request,
  context: WorkspacesContext,
): Promise<Response | undefined> {
  const options = { prefix: WORKSPACES_API_BASE_PATH, context } as const;
  const document = await documentHandler.handle(request, options);
  if (document.matched) return document.response;
  const { matched, response } = await handler.handle(request, options);
  return matched ? response : undefined;
}
