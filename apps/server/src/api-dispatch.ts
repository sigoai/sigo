import {
  ENVIRONMENTS_RATE_LIMIT,
  handleAccountEnvironments,
  handleBootstrapGrant,
  isAccountEnvironmentPath,
  WebCors,
  type AccountCredentialPolicy,
  type AccountService,
  type AccountServiceConfig,
  type RateLimitRule,
} from "@sigo/accounts/server";
import {
  CLOUD_ENVIRONMENTS_PATH,
  CLOUD_PLAN_PATH,
  CLOUD_USAGE_PATH,
  OAUTH_CALLBACK_PATH,
  OAUTH_CLIENT_METADATA_PATH,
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
import { findCloudEnvironment } from "@sigo/cloud-environments/server";
import { isExplainersPath } from "@sigo/explainers/contract";
import {
  EMAIL_TEST_PATH,
  readAccountPushDevicePath,
  readLiveActivityInstallationPath,
  readPushCredentialPath,
  readPushGatewayPath,
  readPushInstallationPath,
} from "@sigo/notifications/contract";
import type { EmailSender } from "@sigo/notifications/email";
import { ENVIRONMENT_LINK_STATUS_PATH, readBootstrapGrantPath } from "@sigo/relay/contract";
import { readComputerUpdateBy, readEnvironmentQuota } from "@sigo/relay/server";
import { isWorkspacesPath } from "@sigo/workspaces/contract";
import type { WorkspaceEntitlement } from "@sigo/workspaces/server";

import { handleEnvironmentLinkStatus } from "./account-environments.ts";
import { API_ROUTE_POLICIES, type ApiRouteId } from "./api-route-policies.ts";
import type { ApiEnv } from "./api.ts";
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
import type { Database } from "./database.ts";
import { handleEmailTest } from "./email-test-api.ts";
import {
  handleExplainerModeration,
  isExplainerModerationPath,
} from "./explainer-moderation-api.ts";
import { publicExplainersOrigin } from "./explainer-public-api.ts";
import { handleExplainersApi } from "./explainers-api.ts";
import { handleLiveActivityInstallationRequest, readApns } from "./live-activity.ts";
import {
  handleAccountPushDeviceRequest,
  handlePushCredentialRequest,
  handlePushGatewayRequest,
  handlePushInstallationRequest,
} from "./push-gateway.ts";
import type { RelayControlPort } from "./relay-control.ts";
import { versionResponse } from "./responses.ts";
import {
  handleEnvironmentWebhookMailbox,
  handleOAuthCallback,
  handleOAuthClientMetadata,
  handleRegisterWebhookRoute,
  handleWebhookIngress,
  handleWebhookRouteAction,
} from "./webhook-api.ts";
import { workspaceFileArchive } from "./workspace-files.ts";
import { handleLark } from "./workspaces-api-lark.ts";
import { handleWorkspacesApi } from "./workspaces-api.ts";

// Ordered API dispatch tables binding every Service HTTP/WS route to its declared credential policy in `API_ROUTE_POLICIES`.

export interface ApiContext {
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

interface AccountApiContext extends ApiContext {
  accounts: AccountService;
  config: AccountServiceConfig;
}

export interface StatelessApiRoute {
  readonly id: ApiRouteId;
  readonly policy: AccountCredentialPolicy;
  match(request: Request, url: URL, env: ApiEnv): Response | undefined;
}

export interface ServiceApiRoute {
  readonly id: ApiRouteId;
  readonly policy: AccountCredentialPolicy;
  readonly requiresAccounts?: boolean;
  match(
    context: ApiContext,
    relay: RelayControlPort,
  ): Promise<Response | undefined> | Response | undefined;
}

function statelessRoute(
  id: ApiRouteId,
  match: (request: Request, url: URL, env: ApiEnv) => Response | undefined,
): StatelessApiRoute {
  return { id, policy: API_ROUTE_POLICIES[id].policy, match };
}

function accountRoute(
  id: ApiRouteId,
  match: (
    context: AccountApiContext,
    relay: RelayControlPort,
  ) => Promise<Response | undefined> | Response | undefined,
): ServiceApiRoute {
  return {
    id,
    policy: API_ROUTE_POLICIES[id].policy,
    requiresAccounts: true,
    match: (context, relay) => {
      if (!context.accounts || !context.config) return undefined;
      return match({ ...context, accounts: context.accounts, config: context.config }, relay);
    },
  };
}

function serviceRoute(
  id: ApiRouteId,
  match: (
    context: ApiContext,
    relay: RelayControlPort,
  ) => Promise<Response | undefined> | Response | undefined,
): ServiceApiRoute {
  return { id, policy: API_ROUTE_POLICIES[id].policy, match };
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

/** Stateless routes handled before opening D1 or Durable Objects (ADR-0030). */
export const STATELESS_API_ROUTES: readonly StatelessApiRoute[] = [
  statelessRoute("version", (_request, url, env) =>
    url.pathname === "/version" ? versionResponse("sigo-server", env) : undefined,
  ),
  statelessRoute("oauth_callback", (request, url, env) =>
    url.pathname === OAUTH_CALLBACK_PATH
      ? handleOAuthCallback(request, env.SIGO_WEB_ORIGIN)
      : undefined,
  ),
  statelessRoute("oauth_client_metadata", (request, url, env) =>
    url.pathname === OAUTH_CLIENT_METADATA_PATH
      ? handleOAuthClientMetadata(
          request,
          env.SIGO_SERVICE_ORIGIN ?? url.origin,
          env.SIGO_WEB_ORIGIN,
        )
      : undefined,
  ),
];

/** Complete ordered API dispatch table; every entry binds to a declared policy in `API_ROUTE_POLICIES`. */
export const SERVICE_API_ROUTES: readonly ServiceApiRoute[] = [
  serviceRoute("webhook_ingress", ({ request, url, cloud }) => {
    const token = readWebhookIngressToken(url.pathname);
    return token ? handleWebhookIngress(request, token, cloud) : undefined;
  }),
  accountRoute("bootstrap_grant", ({ request, url, db, accounts, config }) => {
    const grantFor = readBootstrapGrantPath(url.pathname);
    return grantFor ? handleBootstrapGrant(request, grantFor, accounts, config, db) : undefined;
  }),
  accountRoute("lark", handleLark),
  accountRoute("account_service", ({ request, accounts }) => accounts.handle(request)),
  accountRoute("account_environments", ({ request, url, env, db, accounts, config }, relay) => {
    if (!isAccountEnvironmentPath(url.pathname)) return undefined;
    return handleAccountEnvironments(request, accounts, config, db, {
      relay: {
        statuses: (ids) => relay.environmentStatuses(ids),
        fenceLink: (id, generation, onlyOffline) => relay.fenceLink(id, generation, onlyOffline),
        disconnectLink: (id, generation, superseded) =>
          relay.disconnectLink(id, generation, superseded),
        publishLink: (id, link) => relay.publishLink(id, link),
      },
      isCloud: async (id, accountId) =>
        (await findCloudEnvironment(db, id))?.accountId === accountId,
      quota: readEnvironmentQuota(env),
      updateBy: readComputerUpdateBy(env),
    });
  }),
  accountRoute("environment_link_status", ({ request, url, db }, relay) =>
    url.pathname === ENVIRONMENT_LINK_STATUS_PATH
      ? handleEnvironmentLinkStatus(request, db, relay)
      : undefined,
  ),
  accountRoute("explainer_moderation", ({ request, url, env, accounts }) =>
    isExplainerModerationPath(url.pathname)
      ? handleExplainerModeration(request, accounts, env)
      : undefined,
  ),
  accountRoute("explainers", ({ request, url, env, db, accounts, config }) => {
    if (!isExplainersPath(url.pathname)) return undefined;
    return handleExplainersApi(request, {
      db,
      accounts,
      config,
      stores: env.EXPLAINER_STORE,
      workspaceStore: env.WORKSPACE_STORE,
      enabled: env.SIGO_EXPLAINERS_ENABLED !== "false",
      publicOrigin:
        env.SIGO_PUBLIC_EXPLAINERS_ENABLED === "true"
          ? publicExplainersOrigin(env.SIGO_PUBLIC_EXPLAINERS_ORIGIN)
          : undefined,
    });
  }),
  accountRoute(
    "workspaces",
    ({ request, url, env, db, accounts, config, workspaceEntitlement, email }) => {
      if (!isWorkspacesPath(url.pathname)) return undefined;
      return handleWorkspacesApi(request, {
        larkEnabled: env.SIGO_LARK_ENABLED === "true",
        db,
        accounts,
        config,
        entitlement: workspaceEntitlement,
        email,
        grants: env.WORKSPACE_GRANTS,
        workspaceStore: env.WORKSPACE_STORE,
        collabRooms: env.COLLAB_ROOM,
        cloudStorage: env.CLOUD_STORAGE,
        archive: workspaceFileArchive(env),
      });
    },
  ),
  accountRoute("email_test", ({ request, url, env, accounts, config, email }) =>
    url.pathname === EMAIL_TEST_PATH
      ? handleEmailTest(request, {
          accounts,
          config,
          email,
          adminSecret: env.SIGO_CLOUD_ADMIN_SECRET,
        })
      : undefined,
  ),
  accountRoute(
    "live_activity_installations",
    async ({ request, url, env, db, accounts, config }) => {
      const installation = readLiveActivityInstallationPath(url.pathname);
      if (!installation) return undefined;
      const cors = new WebCors(config.webOrigin);
      return (
        (await rateLimited(request, accounts, cors, ENVIRONMENTS_RATE_LIMIT)) ??
        handleLiveActivityInstallationRequest(request, installation, accounts, {
          db,
          apns: readApns(env),
        })
      );
    },
  ),
  accountRoute("account_push_devices", async ({ request, url, db, accounts, config }) => {
    const device = readAccountPushDevicePath(url.pathname);
    if (!device) return undefined;
    const cors = new WebCors(config.webOrigin);
    return (
      (await rateLimited(request, accounts, cors, ENVIRONMENTS_RATE_LIMIT)) ??
      handleAccountPushDeviceRequest(request, device, accounts, db)
    );
  }),
  accountRoute("cloud_usage", ({ request, url, db, accounts, config }) =>
    url.pathname === CLOUD_USAGE_PATH ? handleCloudUsage(request, accounts, config, db) : undefined,
  ),
  accountRoute("cloud_plan", ({ request, url, env, db, accounts, config }) =>
    url.pathname === CLOUD_PLAN_PATH
      ? handleCloudPlan(request, accounts, config, db, env.SIGO_CLOUD_ADMIN_SECRET)
      : undefined,
  ),
  accountRoute("cloud_environments_create", ({ request, url, cloud, accounts, config }) =>
    url.pathname === CLOUD_ENVIRONMENTS_PATH
      ? handleCreateCloudEnvironment(request, accounts, config, cloud)
      : undefined,
  ),
  accountRoute("cloud_migrations", ({ request, url, cloud, accounts, config }) => {
    const migrationId = readMigrationStagePath(url.pathname);
    return migrationId
      ? handleCloudMigrationStage(request, migrationId, accounts, config, cloud)
      : undefined;
  }),
  accountRoute("webhook_route_action", ({ request, url, cloud, accounts, config }) => {
    const action = readWebhookRoutePath(url.pathname);
    return action ? handleWebhookRouteAction(request, action, accounts, config, cloud) : undefined;
  }),
  serviceRoute("webhook_routes_register", ({ request, url, db, accounts, config }) =>
    url.pathname === WEBHOOK_ROUTES_PATH
      ? handleRegisterWebhookRoute(request, accounts, config, db)
      : undefined,
  ),
  serviceRoute("cloud_environment_action", ({ request, url, cloud, accounts, config }) => {
    const cloudEnvRoute = readCloudEnvironmentPath(url.pathname);
    return cloudEnvRoute
      ? handleCloudEnvironmentAction(request, cloudEnvRoute, accounts, config, cloud)
      : undefined;
  }),
  serviceRoute("bot_presence_snapshot", ({ request, url, cloud, accounts, config }) => {
    const envId = readBotPresenceSnapshotPath(url.pathname);
    return envId ? handleBotPresenceSnapshot(request, envId, accounts, config, cloud) : undefined;
  }),
  serviceRoute("bot_read_archive_page", ({ request, url, cloud, accounts, config }) => {
    const archive = readBotReadArchivePagePath(url.pathname);
    return archive
      ? handleBotReadArchivePage(
          request,
          archive.environmentId,
          archive.botId,
          archive.pageId,
          accounts,
          config,
          cloud,
        )
      : undefined;
  }),
  serviceRoute("bot_read_snapshot", ({ request, url, cloud, accounts, config }) => {
    const read = readBotReadSnapshotPath(url.pathname);
    return read
      ? handleBotReadSnapshot(request, read.environmentId, read.botId, accounts, config, cloud)
      : undefined;
  }),
  serviceRoute("bot_migration_snapshot", ({ request, url, cloud, accounts, config }) => {
    const migration = readBotMigrationSnapshotPath(url.pathname);
    return migration
      ? handleBotMigrationSnapshot(
          request,
          migration.environmentId,
          migration.botId,
          accounts,
          config,
          cloud,
        )
      : undefined;
  }),
  serviceRoute("environment_webhook_mailbox", ({ request, url, cloud }) => {
    const mailboxRoute = readEnvironmentWebhookMailboxPath(url.pathname);
    return mailboxRoute ? handleEnvironmentWebhookMailbox(request, mailboxRoute, cloud) : undefined;
  }),
  serviceRoute("push_gateway", ({ request, url, env, db, accounts }) => {
    const pushRoute = readPushGatewayPath(url.pathname);
    return pushRoute
      ? handlePushGatewayRequest(
          request,
          pushRoute,
          db,
          accounts,
          env.EXPO_ACCESS_TOKEN,
          readApns(env),
        )
      : undefined;
  }),
  serviceRoute("push_installations", ({ request, url, env, db, accounts }) => {
    const installationRoute = readPushInstallationPath(url.pathname);
    return installationRoute
      ? handlePushInstallationRequest(
          request,
          installationRoute,
          { db, expoAccessToken: env.EXPO_ACCESS_TOKEN, apns: readApns(env) },
          accounts,
        )
      : undefined;
  }),
  serviceRoute("push_credentials", ({ request, url, env, db, accounts }) => {
    const credentialAction = readPushCredentialPath(url.pathname);
    return credentialAction
      ? handlePushCredentialRequest(
          request,
          credentialAction,
          { db, expoAccessToken: env.EXPO_ACCESS_TOKEN, apns: readApns(env) },
          accounts,
        )
      : undefined;
  }),
];
