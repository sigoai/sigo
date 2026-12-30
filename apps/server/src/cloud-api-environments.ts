import {
  authenticateForPolicy,
  readJsonBody,
  SESSION_OR_PAT_CREDENTIAL,
  WebCors,
  type AccountService,
  type AccountServiceConfig,
} from "@sigo/accounts/server";
import {
  CLOUD_ADMIN_SECRET_HEADER,
  cloudHeartbeatRequestSchema,
  cloudHibernateRequestSchema,
  cloudWakeRequestSchema,
  createCloudEnvironmentRequestSchema,
  updateCloudPlanRequestSchema,
  type CloudEnvironmentRoute,
} from "@sigo/cloud-environments/contract";
import {
  findCloudEnvironment,
  getCloudUsage,
  readAccountPlan,
  provisionCloudEnvironment,
  setAccountPlan,
} from "@sigo/cloud-environments/server";
import { findEnvironmentLinkState, recordEnvironmentOrigin } from "@sigo/relay/server";

import {
  jsonResponse,
  MAX_CONTROL_BODY,
  timingSafeSecretMatch,
  verifySignedEnvironment,
  type CloudApiDeps,
} from "./cloud-api-support.ts";
import type { Database } from "./database.ts";
import { readBoundedText } from "./request-body.ts";

// Account-facing Cloud control plane: usage and plan administration, Cloud environment provisioning, and
// `/v1/cloud/environments/:id/{status|wake|hibernate|heartbeat|migration-export}`.

/** `GET /v1/cloud/usage`: returns daily cloud runtime usage, 80% warning, exhaustion, and Cloud environment list. */
export async function handleCloudUsage(
  request: Request,
  accounts: AccountService,
  config: AccountServiceConfig,
  db: Database,
): Promise<Response> {
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS") {
    return cors.preflight(request, { methods: "GET", headers: "Authorization" });
  }
  if (request.method !== "GET") return new Response(null, { status: 405, headers });
  const accountId = (await accounts.authenticate(request))?.accountId;
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
  const summary = await getCloudUsage(db, accountId);
  return jsonResponse(summary, 200, headers);
}

/** `PUT /v1/cloud/plan`: billing/admin-only update for account plan and daily runtime allowance (fails closed with 403 without `SIGO_CLOUD_ADMIN_SECRET`). */
export async function handleCloudPlan(
  request: Request,
  accounts: AccountService,
  config: AccountServiceConfig,
  db: Database,
  cloudAdminSecret: string | undefined,
): Promise<Response> {
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS") {
    return cors.preflight(request, {
      methods: "PUT",
      headers: `Authorization, Content-Type, ${CLOUD_ADMIN_SECRET_HEADER}`,
    });
  }
  if (request.method !== "PUT") return new Response(null, { status: 405, headers });
  const auth = await authenticateForPolicy(accounts, request, SESSION_OR_PAT_CREDENTIAL);
  if (!auth.ok) {
    return auth.reason === "forbidden"
      ? jsonResponse({ error: "credential_forbidden" }, 403, headers)
      : jsonResponse({ error: "session_required" }, 401, headers);
  }
  const accountId = auth.account.accountId;

  const expectedSecret = cloudAdminSecret?.trim();
  const providedSecret = request.headers.get(CLOUD_ADMIN_SECRET_HEADER)?.trim();
  if (
    !expectedSecret ||
    !providedSecret ||
    !(await timingSafeSecretMatch(providedSecret, expectedSecret))
  ) {
    return jsonResponse({ error: "billing_admin_required" }, 403, headers);
  }

  const parsed = updateCloudPlanRequestSchema.safeParse(
    await readJsonBody(request, MAX_CONTROL_BODY),
  );
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);
  await setAccountPlan(db, {
    accountId,
    plan: parsed.data.plan,
    ...(parsed.data.dailyLimitSeconds !== undefined && {
      dailyLimitSeconds: parsed.data.dailyLimitSeconds,
    }),
  });
  const summary = await getCloudUsage(db, accountId);
  return jsonResponse(summary, 200, headers);
}

/** `POST /v1/cloud/environments`: provisions a Cloud environment and initializes its `CloudEnvironmentDO`. */
export async function handleCreateCloudEnvironment(
  request: Request,
  accounts: AccountService,
  config: AccountServiceConfig,
  deps: CloudApiDeps,
): Promise<Response> {
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS") {
    return cors.preflight(request, { methods: "POST", headers: "Authorization, Content-Type" });
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers });
  const accountId = (await accounts.authenticate(request))?.accountId;
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
  const parsed = createCloudEnvironmentRequestSchema.safeParse(
    await readJsonBody(request, MAX_CONTROL_BODY),
  );
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);

  const { environmentId } = parsed.data;

  const plan = await readAccountPlan(deps.db, accountId);
  if (plan.plan === "free" || plan.dailyLimitSeconds <= 0) {
    return jsonResponse({ error: "plan_upgrade_required" }, 402, headers);
  }

  const provisioned = await provisionCloudEnvironment(deps.db, {
    environmentId,
    accountId,
    name: parsed.data.name,
  });
  if (provisioned.status === "taken") {
    return jsonResponse({ error: "environment_taken" }, 409, headers);
  }
  const link = await findEnvironmentLinkState(deps.db, environmentId);
  if (link?.accountId === accountId)
    await recordEnvironmentOrigin(deps.db, { ...link, environmentId }, { kind: "cloud" });
  const stub = deps.cloudEnvironments.getByName(environmentId);
  const status = await stub.configure(environmentId, accountId);
  return jsonResponse(status, provisioned.status === "created" ? 201 : 200, headers);
}

/** Handles `/v1/cloud/environments/:id/{status|wake|hibernate|heartbeat|migration-export}`. */
export async function handleCloudEnvironmentAction(
  request: Request,
  route: CloudEnvironmentRoute,
  accounts: AccountService | undefined,
  config: AccountServiceConfig | undefined,
  deps: CloudApiDeps,
): Promise<Response> {
  const cors = config ? new WebCors(config.webOrigin) : undefined;
  const headers = cors ? cors.headers(request) : {};
  if (request.method === "OPTIONS" && cors) {
    return cors.preflight(request, {
      methods: "GET, POST",
      headers: "Authorization, Content-Type",
    });
  }

  const cloudEnv = await findCloudEnvironment(deps.db, route.environmentId);
  if (!cloudEnv) return jsonResponse({ error: "unknown_environment" }, 404, headers);

  // Migration export is zero-wake and remains accessible even when daily cloud quota is 100% exhausted.
  if (route.action === "migration-export") {
    if (request.method !== "GET") return new Response(null, { status: 405, headers });
    const accountId = accounts ? (await accounts.authenticate(request))?.accountId : undefined;
    if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);
    if (cloudEnv.accountId !== accountId) {
      return jsonResponse({ error: "unknown_environment" }, 404, headers);
    }
    if (!cloudEnv.activeBackupKey) {
      return jsonResponse({ error: "backup_not_found" }, 404, headers);
    }
    const object = await deps.storage.get(cloudEnv.activeBackupKey);
    if (!object) return jsonResponse({ error: "backup_not_found" }, 404, headers);
    return new Response(await object.arrayBuffer(), {
      status: 200,
      headers: {
        ...headers,
        "Content-Type": "application/octet-stream",
        "X-Sigo-Backup-Key": cloudEnv.activeBackupKey,
        "Cache-Control": "no-store",
      },
    });
  }

  const rawBody = request.method === "POST" ? await readBoundedText(request, MAX_CONTROL_BODY) : "";
  if (rawBody === undefined) return jsonResponse({ error: "invalid_request" }, 413, headers);

  let authorizedAccountId: string | undefined;
  if (accounts) {
    const sessionAccount = (await accounts.authenticate(request))?.accountId;
    if (sessionAccount && sessionAccount === cloudEnv.accountId) {
      authorizedAccountId = sessionAccount;
    }
  }
  if (!authorizedAccountId) {
    const signed = await verifySignedEnvironment(request, route.environmentId, deps.db, rawBody);
    if (signed && signed.accountId === cloudEnv.accountId) {
      authorizedAccountId = signed.accountId;
    }
  }
  if (!authorizedAccountId) return jsonResponse({ error: "unauthorized" }, 401, headers);

  const stub = deps.cloudEnvironments.getByName(route.environmentId);
  await stub.configure(route.environmentId, cloudEnv.accountId);

  if (route.action === "status") {
    if (request.method !== "GET") return new Response(null, { status: 405, headers });
    const status = await stub.status();
    if (!status) return jsonResponse({ error: "unknown_environment" }, 404, headers);
    return jsonResponse(status, 200, headers);
  }

  if (request.method !== "POST") return new Response(null, { status: 405, headers });
  let parsedJson: unknown = {};
  if (rawBody.trim().length > 0) {
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ error: "invalid_request" }, 400, headers);
    }
  }

  if (route.action === "wake") {
    const parsed = cloudWakeRequestSchema.safeParse(parsedJson);
    if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);
    if (parsed.data.linkGeneration !== undefined) {
      const link = await findEnvironmentLinkState(deps.db, route.environmentId);
      if (
        link?.accountId !== authorizedAccountId ||
        link.unlinking ||
        link.generation !== parsed.data.linkGeneration
      )
        return jsonResponse({ error: "link_changed" }, 412, headers);
    }
    const result = await stub.wake(parsed.data.reason);
    if (!result.ok) {
      return jsonResponse({ error: "quota_exhausted", status: result.status }, 402, headers);
    }
    return jsonResponse(result.status, 200, headers);
  }

  if (route.action === "hibernate") {
    const parsed = cloudHibernateRequestSchema.safeParse(parsedJson);
    if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);
    const status = await stub.hibernate({
      ...(parsed.data.nextWakeAt !== undefined && { nextWakeAt: parsed.data.nextWakeAt }),
      ...(parsed.data.runtimeSecondsDelta !== undefined && {
        runtimeSecondsDelta: parsed.data.runtimeSecondsDelta,
      }),
      ...(parsed.data.settlementId !== undefined && { settlementId: parsed.data.settlementId }),
    });
    return jsonResponse(status, 200, headers);
  }

  const parsed = cloudHeartbeatRequestSchema.safeParse(parsedJson);
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);
  const result = await stub.heartbeat({
    ...(parsed.data.runtimeSecondsDelta !== undefined && {
      runtimeSecondsDelta: parsed.data.runtimeSecondsDelta,
    }),
    ...(parsed.data.settlementId !== undefined && { settlementId: parsed.data.settlementId }),
    ...(parsed.data.nextWakeAt !== undefined && { nextWakeAt: parsed.data.nextWakeAt }),
  });
  return jsonResponse(result, 200, headers);
}
