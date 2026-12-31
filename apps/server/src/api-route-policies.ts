import {
  ANY_ACCOUNT_CREDENTIAL,
  SESSION_ONLY_CREDENTIAL,
  SESSION_OR_JWT_CREDENTIAL,
  SESSION_OR_PAT_CREDENTIAL,
  type AccountCredentialPolicy,
} from "@sigo/accounts/server";

// Declarative credential policy table for every route dispatched by `apps/server/src/api.ts` (ADR-0087 §5, SIGO-1042).
// Kept free of `cloudflare:workers` imports so unit tests can inspect and enforce completeness directly.

const ANY_ACCOUNT: AccountCredentialPolicy = { kind: "account", allow: ANY_ACCOUNT_CREDENTIAL };
const SESSION_OR_PAT: AccountCredentialPolicy = {
  kind: "account",
  allow: SESSION_OR_PAT_CREDENTIAL,
};
const SESSION_OR_JWT: AccountCredentialPolicy = {
  kind: "account",
  allow: SESSION_OR_JWT_CREDENTIAL,
};
const SESSION_ONLY: AccountCredentialPolicy = { kind: "account", allow: SESSION_ONLY_CREDENTIAL };
const APP_SESSION_ONLY: AccountCredentialPolicy = {
  kind: "account",
  allow: SESSION_ONLY_CREDENTIAL,
  appSessionOnly: true,
};
/** An app session or a JWT it minted; refuses a CLI session in either form (ADR-0075). */
const APP_SESSION_OR_JWT: AccountCredentialPolicy = {
  kind: "account",
  allow: SESSION_OR_JWT_CREDENTIAL,
  appSessionOnly: true,
};
export const LARK_SETTINGS_POLICIES = {
  read: APP_SESSION_OR_JWT,
  write: APP_SESSION_ONLY,
};
const PUBLIC: AccountCredentialPolicy = { kind: "public" };
const ENV_SIGNED: AccountCredentialPolicy = {
  kind: "non_account",
  mechanism: "environment_signature",
};
const DUAL_ANY_ACCOUNT_OR_ENV: AccountCredentialPolicy = {
  kind: "dual",
  allow: ANY_ACCOUNT_CREDENTIAL,
  alternate: "environment_signature",
};

export interface DeclaredApiRoute {
  readonly pattern: string;
  readonly policy: AccountCredentialPolicy;
}

export const API_ROUTE_POLICIES = {
  // Stateless routes (dispatched before opening D1 or Durable Objects)
  version: {
    pattern: "GET /version",
    policy: PUBLIC,
  },
  oauth_callback: {
    pattern: "GET /oauth/callback",
    policy: PUBLIC,
  },
  oauth_client_metadata: {
    pattern: "GET /oauth/client.json",
    policy: PUBLIC,
  },

  // Public sealed-box webhook ingress
  webhook_ingress: {
    pattern: "POST /wh/:token",
    policy: { kind: "non_account", mechanism: "webhook_token" },
  },

  // Account, Environment link, and BootstrapGrant routes
  bootstrap_grant: {
    pattern: "POST /v1/account/environments/:id/grant",
    policy: SESSION_OR_PAT,
  },
  lark: {
    pattern:
      "/v1/workspaces/:id/lark, /v1/workspaces/:id/lark/verification, /v1/workspaces/:id/lark/address, /v1/workspaces/:id/lark/changes, /v1/lark/access, /v1/lark/verify, /v1/lark/authorize, /v1/lark/login, /v1/lark/decision, /api/auth/callback/lark",
    policy: {
      kind: "sub_router",
      routes: {
        "GET /v1/lark/authorize": PUBLIC,
        "GET /v1/lark/access": ANY_ACCOUNT,
        "GET /v1/lark/verify": PUBLIC,
        "PUT /v1/workspaces/:id/lark/address": LARK_SETTINGS_POLICIES.write,
        "GET /v1/workspaces/:id/lark/verification": LARK_SETTINGS_POLICIES.read,
        "PUT|PATCH /v1/workspaces/:id/lark/verification": LARK_SETTINGS_POLICIES.write,
        "GET /v1/workspaces/:id/lark/changes": LARK_SETTINGS_POLICIES.read,
        "POST /v1/workspaces/:id/lark/changes": LARK_SETTINGS_POLICIES.write,
        "POST /v1/lark/login": PUBLIC,
        "POST /v1/lark/decision": PUBLIC,
        "GET /api/auth/callback/lark": PUBLIC,
        "GET /v1/workspaces/:id/lark": LARK_SETTINGS_POLICIES.read,
        "POST|PUT|PATCH|DELETE /v1/workspaces/:id/lark": LARK_SETTINGS_POLICIES.write,
      },
    },
  },
  account_service: {
    pattern:
      "/.well-known/sigo, /v1/{web,cli,desktop}/{sign-in,handoff}, /v1/{desktop,cli}/sign-in-requests*, /v1/account/{sessions,sign-in-methods}*, /api/auth/*",
    policy: {
      kind: "sub_router",
      routes: {
        "GET /.well-known/sigo": PUBLIC,
        "GET /v1/{web,cli,desktop}/{sign-in,handoff}": PUBLIC,
        "POST /v1/desktop/sign-in-requests": PUBLIC,
        "GET /v1/desktop/sign-in-requests/:id{,/browser}": PUBLIC,
        "GET /v1/desktop/sign-in-requests/:id/browser/:provider": PUBLIC,
        "POST /v1/desktop/sign-in-requests/:id/browser": APP_SESSION_ONLY,
        "POST /v1/desktop/sign-in-requests/:id/{claim,confirm,cancel}": PUBLIC,
        "POST /v1/desktop/sign-in-requests/:id/approve": SESSION_ONLY,
        "POST /v1/cli/sign-in-requests": PUBLIC,
        "GET /v1/cli/sign-in-requests/{browser,browser/:provider,oauth}": PUBLIC,
        "GET /v1/cli/sign-in-requests/:id": PUBLIC,
        "POST /v1/cli/sign-in-requests/:id/approve": APP_SESSION_ONLY,
        "POST /v1/cli/sign-in-requests/:id/claim": PUBLIC,
        "POST /v1/cli/sign-in-requests/approve": SESSION_ONLY,
        "POST /api/auth/apple/native-sign-in": PUBLIC,
        "GET /v1/account/sessions": SESSION_ONLY,
        "GET|POST|DELETE /v1/account/sign-in-methods": APP_SESSION_ONLY,
        "GET /v1/account/sign-in-methods/launch": PUBLIC,
        "GET /v1/account/sign-in-methods/browser": PUBLIC,
        "DELETE /v1/account/sessions/:id": SESSION_ONLY,
        "GET /api/auth/jwks": PUBLIC,
        "GET|POST /api/auth/{callback/*,sign-in/social,error,ok}": PUBLIC,
        "POST /api/auth/{one-time-token/verify,add-device-login/redeem,device/code,device/token}":
          PUBLIC,
        "GET /api/auth/get-session": ANY_ACCOUNT,
        "GET /api/auth/token": SESSION_OR_PAT,
        "GET /api/auth/personal-access-token/list": SESSION_OR_JWT,
        "POST /api/auth/personal-access-token/revoke": SESSION_OR_JWT,
        "POST /api/auth/personal-access-token/create": SESSION_ONLY,
        "POST /api/auth/add-device-login/{issue,cancel}": SESSION_ONLY,
        "GET|POST /api/auth/device{,/approve,/deny}": SESSION_ONLY,
        "POST /api/auth/delete-user": SESSION_ONLY,
        "GET|POST /api/auth/* (default-deny for PAT and Account JWT)": SESSION_ONLY,
      },
    },
  },
  account_environments: {
    pattern: "/v1/account/environments*",
    policy: {
      kind: "sub_router",
      routes: {
        "GET /v1/account/environments": ANY_ACCOUNT,
        "POST /v1/account/environments": SESSION_OR_PAT,
        "PATCH /v1/account/environments/:id": ANY_ACCOUNT,
        "DELETE /v1/account/environments/:id": ANY_ACCOUNT,
        "PUT /v1/account/environments/:id/channel-key": {
          kind: "non_account",
          mechanism: "environment_certificate",
        },
        "PUT /v1/account/environments/:id/origin": ENV_SIGNED,
        "GET /v1/account/environments/:id/name": ENV_SIGNED,
      },
    },
  },
  environment_link_status: {
    pattern: "POST /v1/environment-link",
    policy: PUBLIC,
  },
  explainer_moderation: {
    pattern: "GET|POST /v1/operator/explainer-reports*",
    policy: SESSION_ONLY,
  },
  explainers: {
    pattern: "/v1/explainers/*",
    policy: {
      kind: "sub_router",
      routes: {
        "POST /v1/explainers/native/:envId": ENV_SIGNED,
        "POST /v1/explainers/delivery/:envId/*": ENV_SIGNED,
        "WS /v1/explainers/sync": ANY_ACCOUNT,
        "GET /v1/explainers/:id/read-receipts": APP_SESSION_ONLY,
        "POST /v1/explainers/:id/public-link (review|approve|decline)": APP_SESSION_OR_JWT,
        "GET /v1/explainers/search": SESSION_OR_JWT,
        "POST /v1/explainers/:id/share": SESSION_OR_JWT,
        "POST /v1/explainers/shared/:ws/:entry": SESSION_OR_JWT,
        "GET|POST /v1/explainers/shared/:ws/:entry/comments": SESSION_OR_JWT,
        "GET /v1/explainers/:id/public-link": SESSION_OR_JWT,
        "REST /v1/explainers/*": ANY_ACCOUNT,
      },
    },
  },
  workspaces: {
    pattern: "/v1/workspaces/*",
    policy: ANY_ACCOUNT,
  },
  email_test: {
    pattern: "POST /v1/notifications/email-test",
    policy: SESSION_OR_PAT,
  },
  live_activity_installations: {
    pattern: "PUT|DELETE /v1/live-activity/installations/:id",
    policy: SESSION_OR_PAT,
  },
  account_push_devices: {
    pattern: "PUT|DELETE /v1/push/account-devices/:device",
    policy: SESSION_OR_PAT,
  },
  cloud_usage: {
    pattern: "GET /v1/cloud/usage",
    policy: ANY_ACCOUNT,
  },
  cloud_plan: {
    pattern: "PUT /v1/cloud/plan",
    policy: SESSION_OR_PAT,
  },
  cloud_environments_create: {
    pattern: "POST /v1/cloud/environments",
    policy: ANY_ACCOUNT,
  },
  cloud_migrations: {
    pattern: "GET|PUT|DELETE /v1/cloud/migrations/:migrationId",
    policy: ANY_ACCOUNT,
  },
  webhook_route_action: {
    pattern: "POST|DELETE /v1/webhooks/routes/:routeId*",
    policy: ANY_ACCOUNT,
  },

  // Dual-auth & environment-signed routes
  webhook_routes_register: {
    pattern: "POST /v1/webhooks/routes",
    policy: DUAL_ANY_ACCOUNT_OR_ENV,
  },
  cloud_environment_action: {
    pattern: "/v1/cloud/environments/:id{,/wake,/hibernate,/heartbeat,/migration-export}",
    policy: {
      kind: "sub_router",
      routes: {
        "GET /v1/cloud/environments/:id/migration-export": ANY_ACCOUNT,
        "GET|POST /v1/cloud/environments/:id{,/wake,/hibernate,/heartbeat}":
          DUAL_ANY_ACCOUNT_OR_ENV,
      },
    },
  },
  bot_presence_snapshot: {
    pattern: "GET|PUT /v1/environments/:id/bot-presence",
    policy: {
      kind: "sub_router",
      routes: {
        "GET /v1/environments/:id/bot-presence": ANY_ACCOUNT,
        "PUT /v1/environments/:id/bot-presence": ENV_SIGNED,
      },
    },
  },
  bot_read_archive_page: {
    pattern: "GET|PUT /v1/environments/:id/bots/:botId/read-snapshot/pages/:pageId",
    policy: {
      kind: "sub_router",
      routes: {
        "GET /v1/environments/:id/bots/:botId/read-snapshot/pages/:pageId": ANY_ACCOUNT,
        "PUT /v1/environments/:id/bots/:botId/read-snapshot/pages/:pageId": ENV_SIGNED,
      },
    },
  },
  bot_read_snapshot: {
    pattern: "GET|PUT /v1/environments/:id/bots/:botId/read-snapshot",
    policy: {
      kind: "sub_router",
      routes: {
        "GET /v1/environments/:id/bots/:botId/read-snapshot": ANY_ACCOUNT,
        "PUT /v1/environments/:id/bots/:botId/read-snapshot": ENV_SIGNED,
      },
    },
  },
  bot_migration_snapshot: {
    pattern: "GET|PUT /v1/environments/:id/bots/:botId/migration-snapshot",
    policy: {
      kind: "sub_router",
      routes: {
        "GET /v1/environments/:id/bots/:botId/migration-snapshot": ANY_ACCOUNT,
        "PUT /v1/environments/:id/bots/:botId/migration-snapshot": ENV_SIGNED,
      },
    },
  },
  environment_webhook_mailbox: {
    pattern: "GET|POST /v1/environments/:id/webhooks*",
    policy: ENV_SIGNED,
  },

  // Push gateway routes (non-account credentials)
  push_gateway: {
    pattern: "/v1/push/environments/:envId/*",
    policy: ENV_SIGNED,
  },
  push_installations: {
    pattern: "/v1/push/installations/:id*",
    policy: { kind: "non_account", mechanism: "installation_key" },
  },
  push_credentials: {
    pattern: "/v1/push/credential*",
    policy: { kind: "non_account", mechanism: "push_credential" },
  },
} as const satisfies Record<string, DeclaredApiRoute>;

export type ApiRouteId = keyof typeof API_ROUTE_POLICIES;
