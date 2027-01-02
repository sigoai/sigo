import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";

import {
  ACCOUNT_JWT_FORBIDDEN_CODE,
  accountSessionSchema,
  accountTokenSchema,
  authErrorSchema,
  DESKTOP_WEB_SURFACE_ORIGIN,
  INVALID_ACCOUNT_TOKEN_CODE,
  PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
  personalAccessTokenListSchema,
} from "@sigo/accounts/contract";
import {
  CLOUD_ADMIN_SECRET_HEADER,
  generateIngressKeyPair,
  sha256Hex,
} from "@sigo/cloud-environments/contract";
import { COLLAB_ROOM_PROTOCOL } from "@sigo/collab/schema";
import { EXPLAINER_SYNC_PROTOCOL } from "@sigo/explainers/contract";
import { BOOTSTRAP_GRANT_TYPE, RELAY_PROTOCOL_V2 } from "@sigo/relay/contract";
import { WORKSPACE_SYNC_PROTOCOL } from "@sigo/workspaces/contract";
import { generateKeyPair, SignJWT } from "jose";
import { afterEach, describe, test } from "vitest";

import { seedSigningKey, signWithTestKey } from "./accounts.ts";
import { createEnvironment, link, readLinkTag } from "./environments.ts";
import {
  bearer,
  created,
  createToken,
  getSession,
  listTokens,
  revokeToken,
  signedIn,
} from "./personal-access-tokens.ts";
import { TEST_CLOUD_ADMIN_SECRET, type TestService } from "./service.ts";

// Seam 1: Service credential classes over the real API Worker + Durable Objects + Relay + D1 boundary (ADR-0087 §5, SIGO-1042).
// Verifies Account JWT admission on account-scoped routes, 403 refusal on sensitive / trust-changing routes,
// 401 refusal for invalid/expired/wrong-claim JWTs and missing credentials, sigo-app://web origin policy
// (admitted by Service CORS/WS/auth, rejected by Relay), and unchanged session & PAT behavior.

const WEB = "https://web.test";
const UNKNOWN_ORIGINS = [
  "sigo-app://evil",
  "sigo-app://web.evil.test",
  "https://evil.test",
  "null",
];

async function mintAccountJwt(service: TestService, credential: string): Promise<string> {
  const response = await service.fetch("/api/auth/token", {
    headers: { ...bearer(credential), Origin: WEB },
  });
  assert.equal(response.status, 200, await response.clone().text());
  return accountTokenSchema.parse(await response.json()).token;
}

function postAuth(
  service: TestService,
  path: string,
  credential: string,
  body: unknown = {},
  origin = WEB,
) {
  return service.fetch(`/api/auth${path}`, {
    method: "POST",
    headers: { ...bearer(credential), Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function errorCode(response: Response): Promise<string> {
  return authErrorSchema.parse(await response.json()).code;
}

function deviceKey() {
  const jwk = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({
    format: "jwk",
  });
  return { kty: "EC", crv: "P-256", x: jwk.x ?? "", y: jwk.y ?? "" };
}

describe("Service credential classes: Account JWT, session, PAT, anonymous, and sigo-app://web", () => {
  const services: TestService[] = [];
  afterEach(async () => {
    await Promise.all(services.splice(0).map((service) => service.dispose()));
  });

  async function start() {
    const context = await signedIn({
      bindings: {
        SIGO_CLOUD_ADMIN_SECRET: TEST_CLOUD_ADMIN_SECRET,
        SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ORIGIN: "https://pages.sigo.sh",
      },
    });
    services.push(context.service);
    await seedSigningKey(await context.service.d1());
    const pat = await created(context.service, context.session, {
      name: "ci-token",
      expiresInDays: 30,
    });
    const jwt = await mintAccountJwt(context.service, context.session);
    return { ...context, pat, jwt };
  }

  test("Account JWT reads /get-session without emitting set-auth-jwt, and lists/revokes PATs while PAT stays 403", async () => {
    const { service, session, accountId, pat, jwt } = await start();

    const sessionRes = await service.fetch("/api/auth/get-session", {
      headers: { ...bearer(jwt), Origin: DESKTOP_WEB_SURFACE_ORIGIN },
    });
    assert.equal(sessionRes.status, 200, await sessionRes.clone().text());
    assert.equal(sessionRes.headers.get("set-auth-jwt"), null);
    assert.equal(sessionRes.headers.get("access-control-allow-origin"), DESKTOP_WEB_SURFACE_ORIGIN);
    const parsedSession = accountSessionSchema.parse(await sessionRes.json());
    assert.ok(parsedSession);
    assert.equal(parsedSession.user.id, accountId);

    // Interactive session still emits set-auth-jwt on /get-session.
    const interactiveRes = await getSession(service, session);
    assert.equal(interactiveRes.status, 200);
    assert.ok(interactiveRes.headers.get("set-auth-jwt"));

    // PAT list & revoke accept Account JWT and session, reject PAT (403).
    const jwtList = await listTokens(service, jwt);
    assert.equal(jwtList.status, 200, await jwtList.clone().text());
    assert.equal(jwtList.headers.get("set-auth-jwt"), null);
    const listed = personalAccessTokenListSchema.parse(await jwtList.json()).tokens;
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.id, pat.id);

    const patList = await listTokens(service, pat.token);
    assert.equal(patList.status, 403);
    assert.equal(await errorCode(patList), PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE);

    const patRevoke = await revokeToken(service, pat.token, pat.id);
    assert.equal(patRevoke.status, 403);
    assert.equal(await errorCode(patRevoke), PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE);

    const jwtRevoke = await revokeToken(service, jwt, pat.id);
    assert.equal(jwtRevoke.status, 200, await jwtRevoke.clone().text());
    assert.equal(jwtRevoke.headers.get("set-auth-jwt"), null);

    const afterRevoke = personalAccessTokenListSchema.parse(
      await (await listTokens(service, session)).json(),
    ).tokens;
    assert.equal(afterRevoke.length, 0);
  });

  test("sensitive /api/auth/* routes return 403 for valid Account JWT while session behavior is unchanged", async () => {
    const { service, session, pat, jwt } = await start();

    // GET /api/auth/token rejects Account JWT (no self-renewal), while session and PAT succeed.
    const jwtTokenRes = await service.fetch("/api/auth/token", {
      headers: { ...bearer(jwt), Origin: WEB },
    });
    assert.equal(jwtTokenRes.status, 403);
    assert.equal(await errorCode(jwtTokenRes), ACCOUNT_JWT_FORBIDDEN_CODE);
    assert.equal(
      (await service.fetch("/api/auth/token", { headers: bearer(session) })).status,
      200,
    );
    assert.equal(
      (await service.fetch("/api/auth/token", { headers: bearer(pat.token) })).status,
      200,
    );

    const jwtCreate = await createToken(service, jwt, { name: "from-jwt", expiresInDays: 7 });
    assert.equal(jwtCreate.status, 403);
    assert.equal(await errorCode(jwtCreate), ACCOUNT_JWT_FORBIDDEN_CODE);

    const forbiddenPosts: [string, unknown][] = [
      ["/add-device-login/issue", {}],
      ["/add-device-login/cancel", { token: "a".repeat(43) }],
      ["/device/approve", { userCode: "ABCDEFGH" }],
      ["/device/deny", { userCode: "ABCDEFGH" }],
      ["/delete-user", {}],
      ["/sign-out", {}],
      ["/update-user", { name: "attacker" }],
      ["/revoke-sessions", {}],
      ["/revoke-other-sessions", {}],
    ];
    for (const [path, body] of forbiddenPosts) {
      const response = await postAuth(service, path, jwt, body);
      assert.equal(response.status, 403, path);
      assert.equal(await errorCode(response), ACCOUNT_JWT_FORBIDDEN_CODE, path);
    }

    for (const path of ["/api/auth/device?user_code=ABCDEFGH", "/api/auth/list-sessions"]) {
      const response = await service.fetch(path, { headers: bearer(jwt) });
      assert.equal(response.status, 403, path);
      assert.equal(await errorCode(response), ACCOUNT_JWT_FORBIDDEN_CODE, path);
    }

    // Session still works on sensitive routes.
    assert.equal((await postAuth(service, "/add-device-login/issue", session, {})).status, 200);
  });

  test("expired, wrong-issuer, wrong-audience, bad-signature, wrong-typ, and deleted-account JWTs return 401", async () => {
    const { service, session, accountId, jwt } = await start();
    const nowSec = Math.floor(Date.now() / 1000);
    const origin = service.origin.origin;

    const expiredJwt = await signWithTestKey(
      { sub: accountId, iss: origin, aud: origin, iat: nowSec - 1200, exp: nowSec - 60 },
      "JWT",
    );
    const wrongIssJwt = await signWithTestKey(
      {
        sub: accountId,
        iss: "https://other.test",
        aud: origin,
        iat: nowSec - 10,
        exp: nowSec + 600,
      },
      "JWT",
    );
    const wrongAudJwt = await signWithTestKey(
      {
        sub: accountId,
        iss: origin,
        aud: "https://other.test",
        iat: nowSec - 10,
        exp: nowSec + 600,
      },
      "JWT",
    );
    const grantTypedJwt = await signWithTestKey(
      { sub: accountId, iss: origin, aud: origin, iat: nowSec - 10, exp: nowSec + 600 },
      BOOTSTRAP_GRANT_TYPE,
    );
    const { privateKey: foreignKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
    const badSigJwt = await new SignJWT({
      sub: accountId,
      iss: origin,
      aud: origin,
      iat: nowSec - 10,
      exp: nowSec + 600,
    })
      .setProtectedHeader({ alg: "EdDSA", kid: "test-signing-key", typ: "JWT" })
      .sign(foreignKey);

    const invalidTokens = { expiredJwt, wrongIssJwt, wrongAudJwt, grantTypedJwt, badSigJwt };

    for (const [label, candidate] of Object.entries(invalidTokens)) {
      const sessionRes = await getSession(service, candidate);
      assert.equal(sessionRes.status, 401, `${label} /get-session`);
      assert.equal(
        await errorCode(sessionRes),
        INVALID_ACCOUNT_TOKEN_CODE,
        `${label} /get-session`,
      );

      // Forbidden auth route still returns 401 for invalid JWT (never 403).
      const deleteRes = await postAuth(service, "/delete-user", candidate, {});
      assert.equal(deleteRes.status, 401, `${label} /delete-user`);
      assert.equal(await errorCode(deleteRes), INVALID_ACCOUNT_TOKEN_CODE, `${label} /delete-user`);

      // Account-scoped /v1/* routes return 401 for invalid JWT.
      assert.equal(
        (await service.fetch("/v1/account/environments", { headers: bearer(candidate) })).status,
        401,
        `${label} /v1/account/environments`,
      );
      assert.equal(
        (await service.fetch("/v1/workspaces", { headers: bearer(candidate) })).status,
        401,
        `${label} /v1/workspaces`,
      );
      assert.equal(
        (await service.fetch("/v1/explainers", { headers: bearer(candidate) })).status,
        401,
        `${label} /v1/explainers`,
      );
      assert.equal(
        (await service.fetch("/v1/cloud/usage", { headers: bearer(candidate) })).status,
        401,
        `${label} /v1/cloud/usage`,
      );
      assert.equal(
        (
          await service.fetch(`/v1/account/environments/${randomUUID()}/grant`, {
            method: "POST",
            headers: { ...bearer(candidate), "Content-Type": "application/json" },
            body: JSON.stringify({ key: deviceKey() }),
          })
        ).status,
        401,
        `${label} /grant`,
      );
    }

    // Deleting the account invalidates its JWT on /api/auth/* (401).
    assert.equal((await postAuth(service, "/delete-user", session, {})).status, 200);
    assert.equal((await getSession(service, jwt)).status, 401);
    assert.equal((await listTokens(service, jwt)).status, 401);
  });

  test("account-scoped /v1/* routes accept Account JWT, session, and PAT and reject missing credentials with 401", async () => {
    const { service, session, accountId, pat, jwt } = await start();
    const env = createEnvironment();
    const accountFixture = {
      accountId,
      name: "owner",
      email: "owner@example.test",
      sessionToken: session,
    };
    const linked = await link(service, accountFixture, env);
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    const linkTag = await readLinkTag(service, accountFixture, env.id);

    // 1. Workspace control plane (POST + GET /v1/workspaces)
    assert.equal((await service.fetch("/v1/workspaces")).status, 401);
    const createWsRes = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        ...bearer(jwt),
        Origin: DESKTOP_WEB_SURFACE_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "JWT Workspace",
        key: "JWTA",
        address: "jwt-workspace",
        color: "tile-2",
      }),
    });
    assert.equal(createWsRes.status, 201, await createWsRes.clone().text());
    assert.equal(
      createWsRes.headers.get("access-control-allow-origin"),
      DESKTOP_WEB_SURFACE_ORIGIN,
    );
    const ws = (await createWsRes.json()) as { id: string };
    assert.ok(ws.id);

    for (const cred of [jwt, session, pat.token]) {
      const listWs = await service.fetch("/v1/workspaces", {
        headers: { ...bearer(cred), Origin: WEB },
      });
      assert.equal(listWs.status, 200);
    }

    // 2. Explainers REST (list, availability, publish, search)
    assert.equal((await service.fetch("/v1/explainers")).status, 401);
    assert.equal(
      (
        await service.fetch("/v1/explainers/availability", {
          headers: { ...bearer(jwt), Origin: DESKTOP_WEB_SURFACE_ORIGIN },
        })
      ).status,
      204,
    );
    const pubRes = await service.fetch("/v1/explainers", {
      method: "POST",
      headers: {
        ...bearer(jwt),
        Origin: DESKTOP_WEB_SURFACE_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: "JWT Explainer",
        html: "<h1>Hello from JWT</h1>",
        sourceNote: "Published by Account JWT test.",
      }),
    });
    assert.equal(pubRes.status, 201, await pubRes.clone().text());
    const { id: explainerId } = (await pubRes.json()) as { id: string };
    assert.ok(explainerId);
    assert.equal((await service.fetch("/v1/explainers", { headers: bearer(jwt) })).status, 200);
    assert.equal(
      (await service.fetch("/v1/explainers/search?q=JWT", { headers: bearer(jwt) })).status,
      200,
    );
    // PAT still rejected on /v1/explainers/search (403).
    assert.equal(
      (await service.fetch("/v1/explainers/search?q=JWT", { headers: bearer(pat.token) })).status,
      403,
    );
    // Read receipts stays appSession-only: Account JWT and PAT get 403 APP_SESSION_REQUIRED; appSession gets 200.
    const jwtReceipts = await service.fetch(`/v1/explainers/${explainerId}/read-receipts`, {
      headers: bearer(jwt),
    });
    assert.equal(jwtReceipts.status, 403);
    assert.deepEqual(await jwtReceipts.json(), { code: "APP_SESSION_REQUIRED" });
    assert.equal(
      (
        await service.fetch(`/v1/explainers/${explainerId}/read-receipts`, {
          headers: bearer(pat.token),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await service.fetch(`/v1/explainers/${explainerId}/read-receipts`, {
          headers: bearer(session),
        })
      ).status,
      200,
    );
    // Explainer public-link review & approve accept Desktop's bridged Account JWT (DP-131, ADR-0087 §5) while rejecting PAT.
    const jwtPublicReview = await service.fetch(`/v1/explainers/${explainerId}/public-link`, {
      method: "POST",
      headers: {
        ...bearer(jwt),
        Origin: DESKTOP_WEB_SURFACE_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "review", author: false }),
    });
    assert.equal(jwtPublicReview.status, 200, await jwtPublicReview.clone().text());
    const reviewProof = (await jwtPublicReview.json()) as { token: string; version: number };
    const jwtPublicApprove = await service.fetch(`/v1/explainers/${explainerId}/public-link`, {
      method: "POST",
      headers: {
        ...bearer(jwt),
        Origin: DESKTOP_WEB_SURFACE_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "approve",
        token: reviewProof.token,
        version: reviewProof.version,
      }),
    });
    assert.equal(jwtPublicApprove.status, 200, await jwtPublicApprove.clone().text());
    const patPublicReview = await service.fetch(`/v1/explainers/${explainerId}/public-link`, {
      method: "POST",
      headers: {
        ...bearer(pat.token),
        Origin: DESKTOP_WEB_SURFACE_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "review", author: false }),
    });
    assert.equal(patPublicReview.status, 403);
    assert.deepEqual(await patPublicReview.json(), { code: "APPROVAL_REQUIRED" });

    // 3. /v1/account/environments GET + PATCH accept Account JWT (POST is tested as 403 below).
    assert.equal((await service.fetch("/v1/account/environments")).status, 401);
    for (const cred of [jwt, session, pat.token]) {
      const listEnv = await service.fetch("/v1/account/environments", {
        headers: { ...bearer(cred), Origin: DESKTOP_WEB_SURFACE_ORIGIN },
      });
      assert.equal(listEnv.status, 200);
    }
    const renameRes = await service.fetch(`/v1/account/environments/${env.id}`, {
      method: "PATCH",
      headers: {
        ...bearer(jwt),
        Origin: DESKTOP_WEB_SURFACE_ORIGIN,
        "Content-Type": "application/json",
        "If-Match": linkTag,
      },
      body: JSON.stringify({ name: "Renamed by JWT" }),
    });
    assert.equal(renameRes.status, 204);

    // 4. /v1/cloud/* (usage, environments, status, migrations) accept Account JWT.
    assert.equal((await service.fetch("/v1/cloud/usage")).status, 401);
    assert.equal((await service.fetch("/v1/cloud/usage", { headers: bearer(jwt) })).status, 200);
    // Upgrade plan via session + admin secret so cloud environment creation succeeds.
    assert.equal(
      (
        await service.fetch("/v1/cloud/plan", {
          method: "PUT",
          headers: {
            ...bearer(session),
            "Content-Type": "application/json",
            [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
          },
          body: JSON.stringify({ plan: "pro" }),
        })
      ).status,
      200,
    );
    const cloudEnvRes = await service.fetch("/v1/cloud/environments", {
      method: "POST",
      headers: { ...bearer(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({ environmentId: env.id, name: "cloud-jwt" }),
    });
    assert.equal(cloudEnvRes.status, 201, await cloudEnvRes.clone().text());
    assert.equal(
      (await service.fetch(`/v1/cloud/environments/${env.id}`, { headers: bearer(jwt) })).status,
      200,
    );
    const migrationId = randomUUID();
    const ciphertext = "opaque-ciphertext";
    const contentHash = await sha256Hex(ciphertext);
    assert.equal(
      (
        await service.fetch(`/v1/cloud/migrations/${migrationId}`, {
          method: "PUT",
          headers: { ...bearer(jwt), "Content-Type": "application/json" },
          body: JSON.stringify({ ciphertext, contentHash }),
        })
      ).status,
      200,
    );
    assert.equal(
      (await service.fetch(`/v1/cloud/migrations/${migrationId}`, { headers: bearer(jwt) })).status,
      200,
    );

    // 5. /v1/webhooks/routes (register, repoint, delete) accept Account JWT.
    const keys = await generateIngressKeyPair();
    const routeId = randomUUID();
    const tokenHash = await sha256Hex("wh_jwt_token_0123456789");
    const regWebhook = await service.fetch("/v1/webhooks/routes", {
      method: "POST",
      headers: { ...bearer(jwt), "Content-Type": "application/json" },
      body: JSON.stringify({
        routeId,
        botId: "bot-jwt",
        environmentId: env.id,
        ingressPublicKey: keys.publicKey,
        tokenHash,
      }),
    });
    assert.equal(regWebhook.status, 200, await regWebhook.clone().text());
    const delWebhook = await service.fetch(`/v1/webhooks/routes/${routeId}`, {
      method: "DELETE",
      headers: bearer(jwt),
    });
    assert.equal(delWebhook.status, 200);
  });

  test("sensitive /v1/* routes reject Account JWT with 403 while preserving session and PAT behavior", async () => {
    const { service, session, accountId, pat, jwt } = await start();
    const env = createEnvironment();

    // 1. POST /v1/account/environments (link Environment): Account JWT -> 403; PAT -> 200; session -> 200.
    const jwtLink = await link(
      service,
      { accountId, name: "jwt", email: "jwt@example.test", sessionToken: jwt },
      env,
    );
    assert.equal(jwtLink.status, 403, JSON.stringify(jwtLink.body));
    assert.deepEqual(jwtLink.body, { error: "credential_forbidden" });

    const patLink = await link(
      service,
      { accountId, name: "pat", email: "pat@example.test", sessionToken: pat.token },
      env,
    );
    assert.equal(patLink.status, 200, JSON.stringify(patLink.body));

    // 2. POST /v1/account/environments/:id/grant (BootstrapGrant): Account JWT -> 403; session -> 200; PAT -> 200; anonymous -> 401.
    const grantPath = `/v1/account/environments/${env.id}/grant`;
    const body = JSON.stringify({ key: deviceKey() });
    assert.equal(
      (
        await service.fetch(grantPath, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        })
      ).status,
      401,
    );
    const jwtGrant = await service.fetch(grantPath, {
      method: "POST",
      headers: { ...bearer(jwt), Origin: WEB, "Content-Type": "application/json" },
      body,
    });
    assert.equal(jwtGrant.status, 403);
    assert.deepEqual(await jwtGrant.json(), { error: "credential_forbidden" });

    assert.equal(
      (
        await service.fetch(grantPath, {
          method: "POST",
          headers: { ...bearer(session), Origin: WEB, "Content-Type": "application/json" },
          body,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await service.fetch(grantPath, {
          method: "POST",
          headers: { ...bearer(pat.token), Origin: WEB, "Content-Type": "application/json" },
          body,
        })
      ).status,
      200,
    );

    // 3. Operator, admin, and mobile-only routes reject Account JWT with 403.
    assert.equal(
      (await service.fetch("/v1/operator/explainer-reports", { headers: bearer(jwt) })).status,
      403,
    );
    assert.equal(
      (await service.fetch("/v1/operator/explainer-reports", { headers: bearer(pat.token) }))
        .status,
      401,
    );
    assert.equal(
      (
        await service.fetch("/v1/cloud/plan", {
          method: "PUT",
          headers: {
            ...bearer(jwt),
            "Content-Type": "application/json",
            [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
          },
          body: JSON.stringify({ plan: "pro" }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await service.fetch("/v1/notifications/email-test", {
          method: "POST",
          headers: {
            ...bearer(jwt),
            "Content-Type": "application/json",
            [CLOUD_ADMIN_SECRET_HEADER]: TEST_CLOUD_ADMIN_SECRET,
          },
          body: JSON.stringify({ to: "ops@example.test" }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await service.fetch(`/v1/live-activity/installations/${randomUUID()}`, {
          method: "PUT",
          headers: { ...bearer(jwt), "Content-Type": "application/json" },
          body: JSON.stringify({}),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await service.fetch(`/v1/push/account-devices/${randomUUID()}`, {
          method: "PUT",
          headers: { ...bearer(jwt), "Content-Type": "application/json" },
          body: JSON.stringify({}),
        })
      ).status,
      403,
    );
  });

  test("sigo-app://web passes Service CORS preflight and Sync/Collab/Explainers WS upgrades, unknown origins and Relay reject it", async () => {
    const { service, jwt } = await start();

    // 1. REST CORS preflight & actual responses allow sigo-app://web and reject unknown origins.
    const preflightPaths = [
      "/api/auth/get-session",
      "/api/auth/personal-access-token/list",
      "/v1/workspaces",
      "/v1/explainers",
      "/v1/account/environments",
      "/v1/cloud/usage",
    ];
    for (const path of preflightPaths) {
      const ok = await service.fetch(path, {
        method: "OPTIONS",
        headers: {
          Origin: DESKTOP_WEB_SURFACE_ORIGIN,
          "Access-Control-Request-Headers": "authorization, content-type",
        },
      });
      assert.equal(ok.status, 204, `preflight ${path}`);
      assert.equal(
        ok.headers.get("access-control-allow-origin"),
        DESKTOP_WEB_SURFACE_ORIGIN,
        `preflight ACAO ${path}`,
      );

      for (const badOrigin of UNKNOWN_ORIGINS) {
        const denied = await service.fetch(path, {
          method: "OPTIONS",
          headers: { Origin: badOrigin },
        });
        assert.equal(denied.status, 403, `preflight denied ${badOrigin} on ${path}`);
      }
    }

    // 2. WebSocket upgrades on Workspace sync, CollabRoom DO, and Explainers sync accept sigo-app://web + Account JWT.
    const createWs = await service.fetch("/v1/workspaces", {
      method: "POST",
      headers: {
        ...bearer(jwt),
        Origin: DESKTOP_WEB_SURFACE_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "WS Workspace",
        key: "WSOK",
        address: "ws-workspace",
        color: "tile-2",
      }),
    });
    assert.equal(createWs.status, 201);
    const { id: workspaceId } = (await createWs.json()) as { id: string };

    const wsSync = await service.dispatchApi(`/v1/workspaces/${workspaceId}/sync`, {
      headers: {
        Upgrade: "websocket",
        Origin: DESKTOP_WEB_SURFACE_ORIGIN,
        "x-sigo-recovery-generation": "1",
        "Sec-WebSocket-Protocol": `${WORKSPACE_SYNC_PROTOCOL}, ${jwt}`,
      },
    });
    assert.equal(wsSync.status, 101);
    wsSync.webSocket?.accept();
    wsSync.webSocket?.close(1000);

    const wsExplainers = await service.dispatchApi("/v1/explainers/sync", {
      headers: {
        Upgrade: "websocket",
        Origin: DESKTOP_WEB_SURFACE_ORIGIN,
        "Sec-WebSocket-Protocol": `${EXPLAINER_SYNC_PROTOCOL}, ${jwt}`,
      },
    });
    assert.equal(wsExplainers.status, 101);
    wsExplainers.webSocket?.accept();
    wsExplainers.webSocket?.close(1000);

    // CollabRoom WS with sigo-app://web passes origin & Account JWT auth (404 because task room doesn't exist, NOT 401/403).
    const collabPath = `/v1/workspaces/${workspaceId}/rooms/task-description:${randomUUID()}`;
    const wsCollab = await service.dispatchApi(collabPath, {
      headers: {
        Upgrade: "websocket",
        Origin: DESKTOP_WEB_SURFACE_ORIGIN,
        "Sec-WebSocket-Protocol": `${COLLAB_ROOM_PROTOCOL}, ${jwt}`,
      },
    });
    assert.notEqual(wsCollab.status, 401);
    assert.notEqual(wsCollab.status, 403);

    // Unknown origins are rejected with 403 on all Sync/Collab/Explainers WS upgrades.
    for (const badOrigin of UNKNOWN_ORIGINS) {
      assert.equal(
        (
          await service.dispatchApi(`/v1/workspaces/${workspaceId}/sync`, {
            headers: {
              Upgrade: "websocket",
              Origin: badOrigin,
              "x-sigo-recovery-generation": "1",
              "Sec-WebSocket-Protocol": `${WORKSPACE_SYNC_PROTOCOL}, ${jwt}`,
            },
          })
        ).status,
        403,
        `workspace sync WS ${badOrigin}`,
      );
      assert.equal(
        (
          await service.dispatchApi("/v1/explainers/sync", {
            headers: {
              Upgrade: "websocket",
              Origin: badOrigin,
              "Sec-WebSocket-Protocol": `${EXPLAINER_SYNC_PROTOCOL}, ${jwt}`,
            },
          })
        ).status,
        403,
        `explainers sync WS ${badOrigin}`,
      );
      assert.equal(
        (
          await service.dispatchApi(collabPath, {
            headers: {
              Upgrade: "websocket",
              Origin: badOrigin,
              "Sec-WebSocket-Protocol": `${COLLAB_ROOM_PROTOCOL}, ${jwt}`,
            },
          })
        ).status,
        403,
        `collab WS ${badOrigin}`,
      );
    }

    // 3. CRITICAL (ADR-0087 §5): Relay MUST continue rejecting sigo-app://web with 403!
    const relayRes = await service.dispatchRelay(`/v2/environments/${randomUUID()}/client`, {
      headers: {
        Upgrade: "websocket",
        Origin: DESKTOP_WEB_SURFACE_ORIGIN,
        "Sec-WebSocket-Protocol": `${RELAY_PROTOCOL_V2}, ${jwt}`,
      },
    });
    assert.equal(relayRes.status, 403);
  });
});
