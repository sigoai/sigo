import assert from "node:assert/strict";

import {
  accountTokenSchema,
  authErrorSchema,
  INVALID_PERSONAL_ACCESS_TOKEN_CODE,
  PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
  personalAccessTokenListSchema,
  personalAccessTokenSessionSchema,
} from "@sigo/accounts/contract";
import { createLocalJWKSet, jwtVerify } from "jose";
import { afterEach, describe, test } from "vitest";

import {
  bearer,
  created,
  createToken,
  DAY_MS,
  environments,
  getSession,
  listTokens,
  revokeToken,
  signedIn,
} from "./personal-access-tokens.ts";
import type { TestService } from "./service.ts";

// Seam 1: personal access tokens (ADR-0050) over the Service HTTP boundary. Each case signs in through fake GitHub OAuth,
// creates a token with that interactive session, then uses the token as a Bearer credential.

describe("personal access tokens", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("create returns the full token once; list shows metadata only; D1 keeps only the hash", async () => {
    const context = await signedIn();
    service = context.service;
    const before = Date.now();
    const token = await created(service, context.session, {
      name: "  CI deploy  ",
      expiresInDays: 30,
    });
    const after = Date.now();
    assert.equal(token.name, "CI deploy");
    assert.equal(token.displayPrefix, token.token.slice(0, 13));
    assert.ok(token.createdAt >= before && token.createdAt <= after);
    assert.ok(token.expiresAt !== null);
    assert.ok(token.expiresAt >= before + 30 * DAY_MS && token.expiresAt <= after + 30 * DAY_MS);

    const forever = await created(service, context.session, {
      name: "nightly",
      expiresInDays: null,
    });
    assert.equal(forever.expiresAt, null);

    const listed = await listTokens(service, context.session);
    assert.equal(listed.status, 200);
    const text = await listed.text();
    assert.ok(!text.includes(token.token) && !text.includes(forever.token));
    assert.ok(!/hash/i.test(text));
    const { tokens } = personalAccessTokenListSchema.parse(JSON.parse(text));
    assert.deepEqual(
      tokens.map(({ id, name, displayPrefix, expiresAt, lastUsedAt }) => ({
        id,
        name,
        displayPrefix,
        expiresAt,
        lastUsedAt,
      })),
      [
        {
          id: forever.id,
          name: "nightly",
          displayPrefix: forever.displayPrefix,
          expiresAt: null,
          lastUsedAt: null,
        },
        {
          id: token.id,
          name: "CI deploy",
          displayPrefix: token.displayPrefix,
          expiresAt: token.expiresAt,
          lastUsedAt: null,
        },
      ],
    );

    // The one permitted storage assertion: plaintext tokens never reach D1.
    const rows = await (await service.d1()).prepare("SELECT * FROM personal_access_tokens").all();
    const dump = JSON.stringify(rows.results);
    assert.equal(rows.results.length, 2);
    assert.ok(!dump.includes(token.token) && !dump.includes(forever.token));
  });

  test("create validates the name and expiration choice", async () => {
    const context = await signedIn();
    service = context.service;
    for (const body of [
      { name: "   ", expiresInDays: 90 },
      { name: "x".repeat(65), expiresInDays: 90 },
      { name: "ok", expiresInDays: 14 },
      { name: "ok" },
    ])
      assert.equal(
        (await createToken(service, context.session, body)).status,
        400,
        JSON.stringify(body),
      );
    assert.equal(
      (await created(service, context.session, { name: "x".repeat(64), expiresInDays: 7 })).name,
      "x".repeat(64),
    );
  });

  test("a token calls /v1, get-session (with its expiry), and /api/auth/token", async () => {
    const context = await signedIn();
    service = context.service;
    const token = await created(service, context.session, { name: "script", expiresInDays: 90 });

    const listed = await environments(service, token.token);
    assert.equal(listed.status, 200);

    const sessionResponse = await getSession(service, token.token);
    assert.equal(sessionResponse.status, 200);
    const session = personalAccessTokenSessionSchema.parse(await sessionResponse.json());
    assert.equal(session.user.id, context.accountId);
    assert.deepEqual(session.personalAccessToken, { id: token.id, expiresAt: token.expiresAt });

    const issued = await service.fetch("/api/auth/token", { headers: bearer(token.token) });
    assert.equal(issued.status, 200);
    const { token: jwt } = accountTokenSchema.parse(await issued.json());
    const jwks = createLocalJWKSet(
      (await (await service.fetch("/api/auth/jwks")).json()) as Parameters<
        typeof createLocalJWKSet
      >[0],
    );
    const verified = await jwtVerify(jwt, jwks, {
      issuer: service.origin.origin,
      audience: service.origin.origin,
    });
    assert.equal(verified.payload.sub, context.accountId);

    // Using a token creates no account session row.
    const sessions = await (
      await service.d1()
    )
      .prepare("SELECT COUNT(*) AS count FROM account_sessions")
      .first<{ count: number }>();
    assert.equal(sessions?.count, 1);
  });

  test("a token cannot create, list, or revoke tokens", async () => {
    const context = await signedIn();
    service = context.service;
    const token = await created(service, context.session, { name: "script", expiresInDays: 7 });
    for (const response of [
      await createToken(service, token.token, { name: "child", expiresInDays: 7 }),
      await listTokens(service, token.token),
      await revokeToken(service, token.token, token.id),
    ]) {
      assert.equal(response.status, 403);
      assert.equal(
        authErrorSchema.parse(await response.json()).code,
        PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
      );
    }
    // The token still works and still exists.
    assert.equal((await environments(service, token.token)).status, 200);
  });

  test("revoking a token rejects the very next request", async () => {
    const context = await signedIn();
    service = context.service;
    const token = await created(service, context.session, { name: "leaked", expiresInDays: 365 });
    const kept = await created(service, context.session, { name: "kept", expiresInDays: 365 });
    assert.equal((await environments(service, token.token)).status, 200);

    const revoked = await revokeToken(service, context.session, token.id);
    assert.equal(revoked.status, 200);

    assert.equal((await environments(service, token.token)).status, 401);
    const rejected = await getSession(service, token.token);
    assert.equal(rejected.status, 401);
    assert.equal(
      authErrorSchema.parse(await rejected.json()).code,
      INVALID_PERSONAL_ACCESS_TOKEN_CODE,
    );
    assert.equal(
      (await service.fetch("/api/auth/token", { headers: bearer(token.token) })).status,
      401,
    );

    const { tokens } = personalAccessTokenListSchema.parse(
      await (await listTokens(service, context.session)).json(),
    );
    assert.deepEqual(
      tokens.map(({ id }) => id),
      [kept.id],
    );
    assert.equal((await environments(service, kept.token)).status, 200);
    // The interactive session is unaffected.
    assert.equal((await environments(service, context.session)).status, 200);
  });
});
