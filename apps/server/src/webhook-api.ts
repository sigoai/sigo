import { WebCors, type AccountService, type AccountServiceConfig } from "@sigo/accounts/server";
import {
  buildOAuthCallbackRedirect,
  oauthClientMetadata,
  encodeBase64,
  MAX_WEBHOOK_HEADERS_BYTES,
  MAX_WEBHOOK_PAYLOAD_BYTES,
  registerWebhookRouteRequestSchema,
  repointWebhookRouteRequestSchema,
  sealWebhookPayload,
  sha256Hex,
  type EnvironmentWebhookMailboxRoute,
  type SealedWebhookDelivery,
  type WebhookRouteAction,
} from "@sigo/cloud-environments/contract";
import {
  deleteWebhookRoute,
  findCloudEnvironment,
  findWebhookRouteByTokenHash,
  getCloudUsage,
  registerWebhookRoute,
  repointWebhookRoute,
} from "@sigo/cloud-environments/server";
import {
  findEnvironmentLink,
  findEnvironmentLinkState,
  verifyEnvironmentRequest,
} from "@sigo/relay/server";

import type { CloudApiDeps } from "./cloud-api.ts";
import type { Database } from "./database.ts";

const MAX_ROUTE_BODY = 8_192;

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { ...headers, "Cache-Control": "no-store" },
  });
}

async function readBoundedBytes(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  const declared = Number(request.headers.get("Content-Length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) return;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | undefined> {
  const bytes = await readBoundedBytes(request, maxBytes);
  return bytes ? new TextDecoder().decode(bytes) : undefined;
}

/**
 * Stateless, zero-persistence `/oauth/callback` bounce endpoint (ADR-0030):
 * forwards third-party OAuth `code`/`state`/`error`/`iss` in the URL fragment to the allowlisted
 * app that `state` names, without touching D1, DO, R2, cookies, or exchanging OAuth tokens on the server.
 */
export function handleOAuthCallback(request: Request, webOrigin: string | undefined): Response {
  if (request.method !== "GET") return new Response(null, { status: 405 });
  const url = new URL(request.url);
  const result = buildOAuthCallbackRedirect({
    webOrigin,
    searchParams: url.searchParams,
  });
  if (!result.ok) {
    return jsonResponse({ error: result.error }, 400);
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: result.location,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}

/** Public, static client ID metadata document of this Service (ADR-0110). */
export function handleOAuthClientMetadata(
  request: Request,
  serviceOrigin: string,
  webOrigin: string | undefined,
): Response {
  if (request.method !== "GET") return new Response(null, { status: 405 });
  return Response.json(oauthClientMetadata({ serviceOrigin, webOrigin }), {
    headers: { "Cache-Control": "public, max-age=3600" },
  });
}

/**
 * Public inbound webhook endpoint (`hooks.<service>/wh/<token>` or `<service>/wh/<token>`):
 * validates body and header size limits, seals raw headers and body immediately in Worker memory
 * using X25519 sealed-box encryption with the Bot route's `ingressPublicKey`, queues ONLY ciphertext
 * in `EnvironmentRelay`'s `SealedWebhookMailbox`, and wakes an unexhausted Cloud environment.
 */
export async function handleWebhookIngress(
  request: Request,
  token: string,
  deps: CloudApiDeps,
): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405 });

  const headerRecord: Record<string, string> = {};
  let headerBytes = 0;
  request.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    // Strip internal Cloudflare edge headers that are not part of the external webhook payload.
    if (lower === "cf-connecting-ip" || lower === "cf-ray" || lower === "cf-visitor") return;
    headerRecord[lower] = value;
    headerBytes += lower.length + value.length + 4;
  });
  if (headerBytes > MAX_WEBHOOK_HEADERS_BYTES) {
    return jsonResponse({ error: "headers_too_large" }, 431);
  }

  const bodyBytes = await readBoundedBytes(request, MAX_WEBHOOK_PAYLOAD_BYTES);
  if (!bodyBytes) {
    return jsonResponse({ error: "payload_too_large" }, 413);
  }

  const tokenHash = await sha256Hex(token);
  const route = await findWebhookRouteByTokenHash(deps.db, tokenHash);
  if (!route) {
    return jsonResponse({ error: "unknown_webhook" }, 404);
  }
  const link = await findEnvironmentLinkState(deps.db, route.environmentId);
  if (link?.accountId !== route.accountId || link.unlinking) {
    return jsonResponse({ error: "unknown_webhook" }, 404);
  }

  const url = new URL(request.url);
  const receivedAt = Date.now();
  const box = await sealWebhookPayload({
    ingressPublicKey: route.ingressPublicKey,
    routeId: route.routeId,
    payload: {
      method: request.method,
      path: url.pathname,
      query: url.search,
      headers: headerRecord,
      bodyBase64: encodeBase64(bodyBytes),
      receivedAt,
    },
  });

  const delivery: SealedWebhookDelivery = {
    deliveryId: crypto.randomUUID(),
    routeId: route.routeId,
    botId: route.botId,
    receivedAt,
    box,
  };

  const enqueued = await deps.relay.enqueueWebhook(
    route.environmentId,
    link.accountId,
    link.generation,
    delivery,
  );
  if (!enqueued) return jsonResponse({ error: "unknown_webhook" }, 404);

  // Wake a Cloud environment only if monthly runtime quota is not exhausted.
  const cloudEnv = await findCloudEnvironment(deps.db, route.environmentId);
  let wakeTriggered = false;
  if (cloudEnv?.accountId === route.accountId) {
    const usage = await getCloudUsage(deps.db, route.accountId, receivedAt);
    const current = await findEnvironmentLinkState(deps.db, route.environmentId);
    if (!usage.exhausted && current?.generation === link.generation && !current.unlinking) {
      const cloudStub = deps.cloudEnvironments.getByName(route.environmentId);
      await cloudStub.configure(route.environmentId, route.accountId);
      const wakeResult = await cloudStub.wake("webhook");
      wakeTriggered = wakeResult.ok;
    }
  }

  return jsonResponse(
    {
      accepted: true,
      deliveryId: delivery.deliveryId,
      queuedCount: enqueued.queuedCount,
      wakeTriggered,
    },
    202,
  );
}

/** `POST /v1/webhooks/routes`: registers a Bot webhook route (token hash + X25519 `ingressPublicKey`). */
export async function handleRegisterWebhookRoute(
  request: Request,
  accounts: AccountService | undefined,
  config: AccountServiceConfig | undefined,
  db: Database,
): Promise<Response> {
  const cors = config ? new WebCors(config.webOrigin) : undefined;
  const headers = cors ? cors.headers(request) : {};
  if (request.method === "OPTIONS" && cors) {
    return cors.preflight(request, { methods: "POST", headers: "Authorization, Content-Type" });
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers });

  const rawBody = await readBoundedText(request, MAX_ROUTE_BODY);
  if (rawBody === undefined) return jsonResponse({ error: "payload_too_large" }, 413, headers);

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: "invalid_request" }, 400, headers);
  }
  const parsed = registerWebhookRouteRequestSchema.safeParse(parsedJson);
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);

  const link = await findEnvironmentLink(db, parsed.data.environmentId);
  if (!link) return jsonResponse({ error: "unknown_environment" }, 404, headers);

  let authorizedAccountId: string | undefined;
  if (accounts) {
    const sessionAccount = (await accounts.authenticate(request))?.accountId;
    if (sessionAccount && sessionAccount === link.accountId) {
      authorizedAccountId = sessionAccount;
    }
  }
  if (!authorizedAccountId) {
    const signed = await verifyEnvironmentRequest({
      publicKey: link.publicKey,
      method: request.method,
      path: new URL(request.url).pathname,
      authorization: request.headers.get("Authorization"),
      body: rawBody,
    });
    if (signed) authorizedAccountId = link.accountId;
  }
  if (!authorizedAccountId) return jsonResponse({ error: "unauthorized" }, 401, headers);

  const result = await registerWebhookRoute(db, {
    routeId: parsed.data.routeId,
    tokenHash: parsed.data.tokenHash,
    accountId: authorizedAccountId,
    botId: parsed.data.botId,
    environmentId: parsed.data.environmentId,
    ingressPublicKey: parsed.data.ingressPublicKey,
  });
  if (!result.ok) return jsonResponse({ error: "route_conflict" }, 409, headers);
  return jsonResponse({ routeId: result.route.routeId }, 200, headers);
}

/** `POST /v1/webhooks/routes/:routeId/repoint` and `DELETE /v1/webhooks/routes/:routeId`. */
export async function handleWebhookRouteAction(
  request: Request,
  action: WebhookRouteAction,
  accounts: AccountService,
  config: AccountServiceConfig,
  deps: CloudApiDeps,
): Promise<Response> {
  const cors = new WebCors(config.webOrigin);
  const headers = cors.headers(request);
  if (request.method === "OPTIONS") {
    return cors.preflight(request, {
      methods: "POST, DELETE",
      headers: "Authorization, Content-Type",
    });
  }
  const accountId = (await accounts.authenticate(request))?.accountId;
  if (!accountId) return jsonResponse({ error: "session_required" }, 401, headers);

  if (action.action === "delete") {
    if (request.method !== "DELETE") return new Response(null, { status: 405, headers });
    const removed = await deleteWebhookRoute(deps.db, action.routeId, accountId);
    if (!removed) return jsonResponse({ error: "not_found" }, 404, headers);
    return jsonResponse({ deleted: true }, 200, headers);
  }

  if (request.method !== "POST") return new Response(null, { status: 405, headers });
  const rawBody = await readBoundedText(request, MAX_ROUTE_BODY);
  if (rawBody === undefined) return jsonResponse({ error: "payload_too_large" }, 413, headers);

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ error: "invalid_request" }, 400, headers);
  }
  const parsed = repointWebhookRouteRequestSchema.safeParse(parsedJson);
  if (!parsed.success) return jsonResponse({ error: "invalid_request" }, 400, headers);

  const targetLink = await findEnvironmentLink(deps.db, parsed.data.targetEnvironmentId);
  if (!targetLink || targetLink.accountId !== accountId) {
    return jsonResponse({ error: "unknown_environment" }, 404, headers);
  }

  const repointed = await repointWebhookRoute(deps.db, {
    routeId: action.routeId,
    accountId,
    targetEnvironmentId: parsed.data.targetEnvironmentId,
    targetIngressPublicKey: parsed.data.targetIngressPublicKey,
  });
  if (!repointed.ok) return jsonResponse({ error: "not_found" }, 404, headers);

  return jsonResponse(
    {
      routeId: repointed.route.routeId,
      previousEnvironmentId: repointed.previousEnvironmentId,
      environmentId: repointed.route.environmentId,
      ingressPublicKey: repointed.route.ingressPublicKey,
    },
    200,
    headers,
  );
}

/**
 * Signed environment HTTP fallback for draining and acknowledging sealed webhook deliveries:
 * - `GET /v1/environments/:id/webhooks`
 * - `POST /v1/environments/:id/webhooks/:deliveryId/ack`
 */
export async function handleEnvironmentWebhookMailbox(
  request: Request,
  route: EnvironmentWebhookMailboxRoute,
  deps: CloudApiDeps,
): Promise<Response> {
  const rawBody = request.method === "POST" ? await readBoundedText(request, MAX_ROUTE_BODY) : "";
  if (rawBody === undefined) return jsonResponse({ error: "payload_too_large" }, 413);

  const link = await findEnvironmentLinkState(deps.db, route.environmentId);
  if (!link || link.unlinking) return jsonResponse({ error: "invalid_signature" }, 401);
  const verified = await verifyEnvironmentRequest({
    publicKey: link.publicKey,
    method: request.method,
    path: new URL(request.url).pathname,
    authorization: request.headers.get("Authorization"),
    body: rawBody,
  });
  if (!verified) return jsonResponse({ error: "invalid_signature" }, 401);

  if (route.action === "list") {
    if (request.method !== "GET") return new Response(null, { status: 405 });
    const pending = await deps.relay.listPendingWebhooks(
      route.environmentId,
      link.accountId,
      link.generation,
    );
    return pending ? jsonResponse(pending, 200) : jsonResponse({ error: "invalid_signature" }, 401);
  }

  if (request.method !== "POST") return new Response(null, { status: 405 });
  const acked = await deps.relay.ackWebhook(
    route.environmentId,
    link.accountId,
    link.generation,
    route.deliveryId,
  );
  return acked ? jsonResponse(acked, 200) : jsonResponse({ error: "invalid_signature" }, 401);
}
