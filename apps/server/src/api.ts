import {
  createAccountService,
  ENVIRONMENTS_RATE_LIMIT,
  handleAccountEnvironments,
  handleBootstrapGrant,
  isAccountEnvironmentPath,
  PersonalAccessTokenRateLimited,
  readAccountProfiles,
  readAccountServiceConfig,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
  type RateLimitRule,
} from "@sigo/accounts/server";
import {
  CLOUD_ENVIRONMENTS_PATH,
  CLOUD_PLAN_PATH,
  CLOUD_USAGE_PATH,
  OAUTH_CALLBACK_PATH,
  readBotMigrationSnapshotPath,
  readBotPresenceSnapshotPath,
  readBotReadArchivePagePath,
  readBotReadSnapshotPath,
  readCloudEnvironmentPath,
  readEnvironmentWebhookMailboxPath,
  readMigrationStagePath,
  readWebhookIngressToken,
  readWebhookRoutePath,
  WEBHOOK_ROUTES_PATH,
} from "@sigo/cloud-environments/contract";
import { isExplainersPath } from "@sigo/explainers/contract";
import {
  EMAIL_TEST_PATH,
  readAccountPushDevicePath,
  readLiveActivityInstallationPath,
  readPushCredentialPath,
  readPushGatewayPath,
  readPushInstallationPath,
} from "@sigo/notifications/contract";
import {
  rateLimitEmails,
  selectEmailSender,
  type EmailEnv,
  type EmailRateLimiter,
  type EmailSender,
} from "@sigo/notifications/email";
import { sweepLiveActivities } from "@sigo/notifications/gateway";
import { ENVIRONMENT_LINK_STATUS_PATH, readBootstrapGrantPath } from "@sigo/relay/contract";
import { readEnvironmentQuota } from "@sigo/relay/server";
import { isWorkspacesPath } from "@sigo/workspaces/contract";
import {
  alwaysAllowWorkspaceEntitlement,
  listAccountDeletionBlockingWorkspaces,
  purgeExpiredWorkspaces,
  type WorkspaceEntitlement,
} from "@sigo/workspaces/server";

import { purgeAccountData } from "./account-cleanup.ts";
import { handleEnvironmentLinkStatus } from "./account-environments.ts";
import {
  handleBotMigrationSnapshot,
  handleBotPresenceSnapshot,
  handleBotReadArchivePage,
  handleBotReadSnapshot,
  handleCloudEnvironmentAction,
  handleCloudMigrationStage,
  handleCloudPlan,
  handleCloudUsage,
  handleCreateCloudEnvironment,
  type CloudApiDeps,
} from "./cloud-api.ts";
import type { CloudEnvironmentDO } from "./cloud-environment.ts";
import type { CollabRoom } from "./collab-room.ts";
import { openDatabase, type Database } from "./database.ts";
import { handleEmailTest } from "./email-test-api.ts";
import { publicExplainersOrigin } from "./explainer-public-api.ts";
import type { ExplainerStore } from "./explainer-store.ts";
import { handleExplainersApi } from "./explainers-api.ts";
import {
  handleLiveActivityInstallationRequest,
  readApns,
  type ApnsBindings,
} from "./live-activity.ts";
import {
  handleAccountPushDeviceRequest,
  handlePushCredentialRequest,
  handlePushGatewayRequest,
  handlePushInstallationRequest,
} from "./push-gateway.ts";
import type { RelayControlPort } from "./relay-control.ts";
import { versionResponse, withResourcePolicy } from "./responses.ts";
import {
  handleEnvironmentWebhookMailbox,
  handleOAuthCallback,
  handleRegisterWebhookRoute,
  handleWebhookIngress,
  handleWebhookRouteAction,
} from "./webhook-api.ts";
import { createWorkspaceStorePort, type WorkspaceStore } from "./workspace-store.ts";
import { handleWorkspacesApi } from "./workspaces-api.ts";

export { CloudEnvironmentDO } from "./cloud-environment.ts";
export { CollabRoom } from "./collab-room.ts";
export { ExplainerStore } from "./explainer-store.ts";
export { WorkspaceStore } from "./workspace-store.ts";
export type { RelayControlPort } from "./relay-control.ts";

/** Bindings of the API role (ADR-0040), shared by `sigo-server` and the self-host Worker. */
export interface ApiEnv extends ApnsBindings, EmailEnv {
  CLOUD_ENVIRONMENT: DurableObjectNamespace<CloudEnvironmentDO>;
  WORKSPACE_STORE: DurableObjectNamespace<WorkspaceStore>;
  COLLAB_ROOM: DurableObjectNamespace<CollabRoom>;
  EXPLAINER_STORE: DurableObjectNamespace<ExplainerStore>;
  SIGO_EXPLAINERS_ENABLED?: string;
  SIGO_PUBLIC_EXPLAINERS_ENABLED?: string;
  SIGO_PUBLIC_EXPLAINERS_ORIGIN?: string;
  CLOUD_STORAGE: R2Bucket;
  DB: D1Database;
  SIGO_WEB_ORIGIN?: string;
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

interface ApiContext {
  request: Request;
  url: URL;
  env: ApiEnv;
  db: Database;
  cloud: CloudApiDeps;
  accounts: AccountService | undefined;
  config: AccountServiceConfig | undefined;
  workspaceEntitlement: WorkspaceEntitlement;
  email: EmailSender;
}

/** Same IP exceeded quota: 429, while still allowing Web to read the error code. */
async function rateLimited(
  request: Request,
  accounts: AccountService,
  cors: WebCors,
  rule: RateLimitRule,
) {
  if (request.method === "OPTIONS" || (await accounts.consumeRateLimit(request, rule))) return;
  return Response.json(
    { error: "rate_limited" },
    {
      status: 429,
      headers: { ...cors.headers(request), "Cache-Control": "no-store", "Retry-After": "60" },
    },
  );
}

/** Account, Environment link, and BootstrapGrant routes plus the Account-session-only routes. */
async function routeAccount(
  { request, url, env, db, cloud, accounts, config, workspaceEntitlement, email }: ApiContext,
  relay: RelayControlPort,
): Promise<Response | undefined> {
  if (!accounts || !config) return;
  const grantFor = readBootstrapGrantPath(url.pathname);
  if (grantFor) return handleBootstrapGrant(request, grantFor, accounts, config, db);
  const accountResponse = accounts.handle(request);
  if (accountResponse) return accountResponse;
  if (isAccountEnvironmentPath(url.pathname)) {
    return handleAccountEnvironments(request, accounts, config, db, {
      statuses: (ids) => relay.environmentStatuses(ids),
      fenceLink: (id, generation) => relay.fenceLink(id, generation),
      disconnectLink: (id, generation) => relay.disconnectLink(id, generation),
      publishLink: (id, link) => relay.publishLink(id, link),
      quota: readEnvironmentQuota(env),
    });
  }
  if (url.pathname === ENVIRONMENT_LINK_STATUS_PATH)
    return handleEnvironmentLinkStatus(request, db);
  if (isExplainersPath(url.pathname)) {
    return handleExplainersApi(request, {
      db,
      accounts,
      config,
      stores: env.EXPLAINER_STORE,
      workspaceStore: env.WORKSPACE_STORE,
      enabled: env.SIGO_EXPLAINERS_ENABLED === "true",
      publicOrigin:
        env.SIGO_PUBLIC_EXPLAINERS_ENABLED === "true"
          ? publicExplainersOrigin(env.SIGO_PUBLIC_EXPLAINERS_ORIGIN)
          : undefined,
    });
  }
  if (isWorkspacesPath(url.pathname)) {
    return handleWorkspacesApi(request, {
      db,
      accounts,
      config,
      entitlement: workspaceEntitlement,
      email,
      workspaceStore: env.WORKSPACE_STORE,
      collabRooms: env.COLLAB_ROOM,
      cloudStorage: env.CLOUD_STORAGE,
      expoAccessToken: env.EXPO_ACCESS_TOKEN,
    });
  }
  if (url.pathname === EMAIL_TEST_PATH) {
    return handleEmailTest(request, {
      accounts,
      config,
      email,
      adminSecret: env.SIGO_CLOUD_ADMIN_SECRET,
    });
  }
  const installation = readLiveActivityInstallationPath(url.pathname);
  if (installation) {
    const cors = new WebCors(config.webOrigin);
    return (
      (await rateLimited(request, accounts, cors, ENVIRONMENTS_RATE_LIMIT)) ??
      handleLiveActivityInstallationRequest(request, installation, accounts, {
        db,
        apns: readApns(env),
      })
    );
  }
  const accountPushDevice = readAccountPushDevicePath(url.pathname);
  if (accountPushDevice) {
    const cors = new WebCors(config.webOrigin);
    return (
      (await rateLimited(request, accounts, cors, ENVIRONMENTS_RATE_LIMIT)) ??
      handleAccountPushDeviceRequest(request, accountPushDevice, accounts, db)
    );
  }

  // Cloud usage, plan, provisioning, and webhook route repointing (account-authenticated).
  if (url.pathname === CLOUD_USAGE_PATH) return handleCloudUsage(request, accounts, config, db);
  if (url.pathname === CLOUD_PLAN_PATH) {
    return handleCloudPlan(request, accounts, config, db, env.SIGO_CLOUD_ADMIN_SECRET);
  }
  if (url.pathname === CLOUD_ENVIRONMENTS_PATH) {
    return handleCreateCloudEnvironment(request, accounts, config, cloud);
  }
  const migrationId = readMigrationStagePath(url.pathname);
  if (migrationId) {
    return handleCloudMigrationStage(request, migrationId, accounts, config, cloud);
  }
  const webhookAction = readWebhookRoutePath(url.pathname);
  if (webhookAction) {
    return handleWebhookRouteAction(request, webhookAction, accounts, config, cloud);
  }
}

/** Routes accepting either an Account Bearer session or a Host daemon Environment-key signature. */
function routeEnvironmentSigned({
  request,
  url,
  db,
  cloud,
  accounts,
  config,
}: ApiContext): Promise<Response> | undefined {
  if (url.pathname === WEBHOOK_ROUTES_PATH) {
    return handleRegisterWebhookRoute(request, accounts, config, db);
  }
  const cloudEnvRoute = readCloudEnvironmentPath(url.pathname);
  if (cloudEnvRoute) {
    return handleCloudEnvironmentAction(request, cloudEnvRoute, accounts, config, cloud);
  }
  const presenceEnvId = readBotPresenceSnapshotPath(url.pathname);
  if (presenceEnvId) {
    return handleBotPresenceSnapshot(request, presenceEnvId, accounts, config, cloud);
  }
  const archive = readBotReadArchivePagePath(url.pathname);
  if (archive) {
    const { environmentId, botId, pageId } = archive;
    return handleBotReadArchivePage(request, environmentId, botId, pageId, accounts, config, cloud);
  }
  const read = readBotReadSnapshotPath(url.pathname);
  if (read) {
    return handleBotReadSnapshot(request, read.environmentId, read.botId, accounts, config, cloud);
  }
  const migration = readBotMigrationSnapshotPath(url.pathname);
  if (migration) {
    const { environmentId, botId } = migration;
    return handleBotMigrationSnapshot(request, environmentId, botId, accounts, config, cloud);
  }
  const mailboxRoute = readEnvironmentWebhookMailboxPath(url.pathname);
  if (mailboxRoute) return handleEnvironmentWebhookMailbox(request, mailboxRoute, cloud);
}

/** Push gateway routes: Host daemon and mobile installations authenticate with their own keys, not an Account session. */
function routePush({ request, url, env, db, accounts }: ApiContext): Promise<Response> | undefined {
  const apns = readApns(env);
  const pushRoute = readPushGatewayPath(url.pathname);
  if (pushRoute) {
    return handlePushGatewayRequest(request, pushRoute, db, accounts, env.EXPO_ACCESS_TOKEN, apns);
  }
  // Self-hosted Service via the official gateway (SIGO-83): mobile fetches credentials with an installation key and Host daemon forwards with them; neither requires an Account session.
  const gateway = { db, expoAccessToken: env.EXPO_ACCESS_TOKEN, apns };
  const installationRoute = readPushInstallationPath(url.pathname);
  if (installationRoute) {
    return handlePushInstallationRequest(request, installationRoute, gateway, accounts);
  }
  const credentialAction = readPushCredentialPath(url.pathname);
  if (credentialAction) {
    return handlePushCredentialRequest(request, credentialAction, gateway, accounts);
  }
}

async function route(
  request: Request,
  env: ApiEnv,
  relay: RelayControlPort,
  options: ApiOptions,
): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === "/version") return versionResponse("sigo-server", env);

  // Stateless zero-persistence OAuth callback redirector (ADR-0030): handled before opening D1 or DOs.
  if (url.pathname === OAUTH_CALLBACK_PATH)
    return handleOAuthCallback(request, env.SIGO_WEB_ORIGIN);

  const db = openDatabase(env.DB);
  const cloud: CloudApiDeps = {
    db,
    cloudEnvironments: env.CLOUD_ENVIRONMENT,
    relay,
    storage: env.CLOUD_STORAGE,
  };

  // Public sealed-box webhook ingress (`hooks.<service>/wh/<token>` or `<service>/wh/<token>`).
  const webhookToken = readWebhookIngressToken(url.pathname);
  if (webhookToken) return handleWebhookIngress(request, webhookToken, cloud);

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
        },
        { waitUntil: options.waitUntil },
      )
    : undefined;
  const context: ApiContext = {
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
  try {
    return (
      (await routeAccount(context, relay)) ??
      (await routeEnvironmentSigned(context)) ??
      (await routePush(context)) ??
      new Response(null, { status: 404 })
    );
  } catch (error) {
    // A personal access token from a client IP that sent too many invalid ones, on any account-authenticated route.
    if (!(error instanceof PersonalAccessTokenRateLimited) || !config) throw error;
    return Response.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: {
          ...new WebCors(config.webOrigin).headers(request),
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
  return withResourcePolicy(await route(request, env, relay, options));
}

async function logFailure(job: string, run: Promise<void>): Promise<void> {
  try {
    await run;
  } catch (error) {
    console.error(`${job} failed`, error);
    throw error;
  }
}

/**
 * Periodic sweep: zeroed Live Activities ending after 30 minutes, 8-hour expirations, and stale reports do not generate
 * requests on their own, and Workspaces past their 7-day restore window are purged for good (ADR-0045).
 */
export async function sweepApi(env: ApiEnv): Promise<void> {
  const db = openDatabase(env.DB);
  // Each job runs to completion even when the other fails; failures are logged per job and fail the cron run together.
  const results = await Promise.allSettled([
    logFailure("Live Activity sweep", sweepLiveActivities({ db, apns: readApns(env) })),
    logFailure(
      "Workspace purge",
      purgeExpiredWorkspaces(db, Date.now(), createWorkspaceStorePort(env.WORKSPACE_STORE)),
    ),
  ]);
  const failures = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason] : [],
  );
  if (failures.length > 0) throw new AggregateError(failures, "API sweep failed");
}
