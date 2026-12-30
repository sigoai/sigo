import {
  createAccountService,
  PersonalAccessTokenRateLimited,
  readAccountProfiles,
  readAccountServiceConfig,
  configuredProviders,
  WebCors,
} from "@sigo/accounts/server";
import {
  rateLimitEmails,
  selectEmailSender,
  type EmailEnv,
  type EmailRateLimiter,
  type EmailSender,
} from "@sigo/notifications/email";
import {
  alwaysAllowWorkspaceEntitlement,
  listAccountDeletionBlockingWorkspaces,
  type WorkspaceEntitlement,
} from "@sigo/workspaces/server";

import { purgeAccountData } from "./account-cleanup.ts";
import { SERVICE_API_ROUTES, STATELESS_API_ROUTES, type ApiContext } from "./api-dispatch.ts";
import type { CloudApiDeps } from "./cloud-api.ts";
import type { CloudEnvironmentDO } from "./cloud-environment.ts";
import type { CollabRoom } from "./collab-room.ts";
import { openDatabase } from "./database.ts";
import type { ExplainerModerationBindings } from "./explainer-moderation-api.ts";
import { publicExplainersOrigin } from "./explainer-public-api.ts";
import {
  larkRemovalGuard,
  larkRemovalImpact,
  suspendAfterLarkRemoval,
} from "./lark-verification.ts";
import type { ApnsBindings } from "./live-activity.ts";
import type { RelayControlPort } from "./relay-control.ts";
import { withResourcePolicy } from "./responses.ts";
import type { WorkspaceFileBindings } from "./workspace-files.ts";
import type { WorkspaceStore } from "./workspace-store.ts";
import {
  endingLarkMethods,
  liveLarkBinding,
  larkSignInTargets,
} from "./workspaces-api-lark-methods.ts";

export { API_ROUTE_POLICIES, type ApiRouteId } from "./api-route-policies.ts";
export { sweepApi } from "./api-sweep.ts";
export { CloudEnvironmentDO } from "./cloud-environment.ts";
export { CollabRoom } from "./collab-room.ts";
export { ExplainerReportIntake } from "./explainer-report-intake.ts";
export { ExplainerStore } from "./explainer-store.ts";
export { WorkspaceGrants } from "./workspace-grants.ts";
export { WorkspaceStore } from "./workspace-store.ts";
export type { RelayControlPort } from "./relay-control.ts";

/** Bindings of the API role (ADR-0040), shared by `sigo-server` and the self-host Worker. */
export interface ApiEnv
  extends WorkspaceFileBindings, ApnsBindings, EmailEnv, ExplainerModerationBindings {
  CLOUD_ENVIRONMENT: DurableObjectNamespace<CloudEnvironmentDO>;
  WORKSPACE_GRANTS: DurableObjectNamespace<import("./workspace-grants.ts").WorkspaceGrants>;
  WORKSPACE_STORE: DurableObjectNamespace<WorkspaceStore>;
  COLLAB_ROOM: DurableObjectNamespace<CollabRoom>;
  SIGO_EXPLAINERS_ENABLED?: string;
  SIGO_PUBLIC_EXPLAINERS_ENABLED?: string;
  SIGO_PUBLIC_EXPLAINERS_ORIGIN?: string;
  CLOUD_STORAGE: R2Bucket;
  DB: D1Database;
  SIGO_WEB_ORIGIN?: string;
  SIGO_LARK_ENABLED?: string;
  // Account service (accounts context): account routes are unavailable when secrets or origin are missing.
  BETTER_AUTH_SECRET?: string;
  SIGO_SERVICE_ORIGIN?: string;
  /** Public Relay origin advertised in discovery. Unset in the self-host Worker, which serves Relay itself. */
  SIGO_RELAY_ORIGIN?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  APPLE_CLIENT_ID?: string;
  APPLE_APP_BUNDLE_IDENTIFIER?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  SIGO_ENVIRONMENT_QUOTA?: string;
  /** Day (`2027-01-24`) by which computers without an origin must run a newer Sigo; clients show nothing while unset. */
  SIGO_COMPUTER_UPDATE_BY?: string;
  // Access token passed by the push gateway when forwarding to Expo Push (required when enhanced push security is enabled on the Expo project).
  EXPO_ACCESS_TOKEN?: string;
  // Server-side billing/admin secret required to call `PUT /v1/cloud/plan` (fails closed with 403 when unset).
  SIGO_CLOUD_ADMIN_SECRET?: string;
  SIGO_RELEASE_SHA?: string;
  SIGO_RELEASE?: string;
  /** Abuse limit for outgoing email (Workers Rate Limiting binding); emails are unlimited without it. */
  EMAIL_RATE_LIMITER?: EmailRateLimiter;
}

/** Ports the Worker entry injects; production entries pass only `waitUntil` and get the defaults otherwise. */
export interface ApiOptions {
  /** Workspace write entitlement (ADR-0045); the official Service and self-hosting always allow until subscriptions exist. */
  workspaceEntitlement?: WorkspaceEntitlement;
  /** The request's `ExecutionContext.waitUntil`, for writes that may finish after the response (token lastUsedAt). */
  waitUntil?: (promise: Promise<unknown>) => void;
  /** Outgoing email channel; defaults to the sender the Worker configuration selects (ADR-0052). */
  emailSender?: EmailSender;
}

function buildApiContext(
  request: Request,
  url: URL,
  env: ApiEnv,
  relay: RelayControlPort,
  options: ApiOptions,
): ApiContext {
  const db = Object.assign(openDatabase(env.DB), {
    verifiedRoster: (id: string) => env.WORKSPACE_GRANTS.getByName(id).roster(id),
  });
  const cloud: CloudApiDeps = {
    db,
    cloudEnvironments: env.CLOUD_ENVIRONMENT,
    relay,
    storage: env.CLOUD_STORAGE,
  };
  const config = readAccountServiceConfig(env);
  const accounts = config
    ? createAccountService(
        db,
        config,
        {
          blockingWorkspacesBeforeDelete: (accountId) =>
            listAccountDeletionBlockingWorkspaces(
              db,
              (ids) => readAccountProfiles(db, ids),
              accountId,
            ),
          beforeDeleteAccount: (accountId) => purgeAccountData(db, env, relay, accountId),
          ...(env.SIGO_LARK_ENABLED === "true" && {
            signInMethods: {
              active: liveLarkBinding,
              ending: (accountId) => endingLarkMethods(db, accountId, configuredProviders(config)),
              targets: (accountId) => larkSignInTargets(db, accountId),
              impacts: (account, region, app) => larkRemovalImpact(env, account, region, app),
              guard: (account, region, app, expected) =>
                larkRemovalGuard(db, account, region, app, expected),
              suspend: (account, region, app) => suspendAfterLarkRemoval(env, account, region, app),
            },
          }),
        },
        { waitUntil: options.waitUntil },
      )
    : undefined;
  return {
    request,
    url,
    env,
    db,
    cloud,
    accounts,
    config,
    workspaceEntitlement: options.workspaceEntitlement ?? alwaysAllowWorkspaceEntitlement,
    email: rateLimitEmails(options.emailSender ?? selectEmailSender(env), env.EMAIL_RATE_LIMITER),
  };
}

/** The one exit for unexpected failures: Web can read the status, and `requestId` finds the logged error. */
function internalError(request: Request, env: ApiEnv, error: unknown): Response {
  const requestId = request.headers.get("Cf-Ray") ?? crypto.randomUUID();
  console.error(`API request ${requestId} failed`, error);
  return Response.json(
    { error: "internal_error", requestId },
    {
      status: 500,
      headers: {
        ...new WebCors(env.SIGO_WEB_ORIGIN).headers(request),
        "Cache-Control": "no-store",
      },
    },
  );
}

async function route(
  request: Request,
  env: ApiEnv,
  relay: RelayControlPort,
  options: ApiOptions,
): Promise<Response> {
  const url = new URL(request.url);
  for (const entry of STATELESS_API_ROUTES) {
    const response = entry.match(request, url, env);
    if (response) return response;
  }
  const context = buildApiContext(request, url, env, relay, options);
  try {
    for (const entry of SERVICE_API_ROUTES) {
      if (entry.requiresAccounts && (!context.accounts || !context.config)) continue;
      const response = await entry.match(context, relay);
      if (response) return response;
    }
    return new Response(null, { status: 404 });
  } catch (error) {
    // A personal access token from a client IP that sent too many invalid ones, on any account-authenticated route.
    if (!(error instanceof PersonalAccessTokenRateLimited) || !context.config) throw error;
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: {
          ...new WebCors(context.config.webOrigin).headers(request),
          "Cache-Control": "no-store",
          "Retry-After": String(error.retryAfterSeconds),
        },
      },
    );
  }
}

/**
 * Public API entry (ADR-0040): every HTTP route of the Service except the Relay WebSockets and Live Preview.
 * `relay` is the private `RelayControl` binding in the official deployment and an in-process object in the self-host Worker.
 * `options` swaps injected ports; only test Worker entries (`apps/server/test/workers/`) pass any.
 */
export async function handleApiRequest(
  request: Request,
  env: ApiEnv,
  relay: RelayControlPort,
  options: ApiOptions = {},
): Promise<Response> {
  const origin = request.headers.get("Origin");
  if (
    origin &&
    (origin === "https://pages.sigo.sh" ||
      origin === publicExplainersOrigin(env.SIGO_PUBLIC_EXPLAINERS_ORIGIN))
  )
    return withResourcePolicy(new Response(null, { status: 403 }));
  try {
    return withResourcePolicy(await route(request, env, relay, options));
  } catch (error) {
    return withResourcePolicy(internalError(request, env, error));
  }
}
