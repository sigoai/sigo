import { accountTokenSchema, INVALID_ACCOUNT_TOKEN_CODE } from "@sigo/accounts/contract";
import { decodeJwt } from "jose";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

import { createTestAccount, seedSigningKey, signWithTestKey } from "./accounts.ts";
import { createEnvironment, link } from "./environments.ts";
import {
  created,
  createToken,
  environments,
  getSession,
  listTokens,
  revokeToken,
} from "./personal-access-tokens.ts";
import { startService, type TestService } from "./service.ts";

// Seam 1: a personal access token exchanged at /api/auth/token must not pass a gate that refuses the token itself
// (ADR-0075, ADR-0087 section 5, SIGO-1264).

let service: TestService | undefined;
afterEach(async () => {
  await service?.dispose();
  service = undefined;
});

const publicLinkReview = z.object({ token: z.uuid(), version: z.number() });

async function setUp() {
  const running = await startService({
    bindings: {
      SIGO_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
      SIGO_PUBLIC_EXPLAINERS_ORIGIN: "https://pages.sigo.sh",
    },
  });
  service = running;
  const db = await running.d1();
  await seedSigningKey(db);
  const account = await createTestAccount(db);
  const pat = await created(running, account.sessionToken, { name: "Agent", expiresInDays: 7 });

  async function exchange(credential: string) {
    const response = await running.fetch("/api/auth/token", {
      headers: { Authorization: `Bearer ${credential}` },
    });
    expect(response.status).toBe(200);
    return accountTokenSchema.parse(await response.json()).token;
  }
  const explainers = (credential: string, path: string, body?: object) =>
    running.fetch(`/v1/explainers${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${credential}`,
        Origin: "https://web.test",
        "Content-Type": "application/json",
      },
      ...(body && { body: JSON.stringify(body) }),
    });

  const published = await explainers(account.sessionToken, "", {
    title: "Plan",
    html: "<p>Private plan.</p>",
    sourceNote: "Source.",
  });
  expect(published.status).toBe(201);
  const { id } = z.object({ id: z.uuid() }).parse(await published.json());

  /** Runs every gate that refuses a personal access token, with an approval a person already reviewed. */
  async function gateStatuses(credential: string) {
    const link = `/${id}/public-link`;
    const reviewed = publicLinkReview.parse(
      await (
        await explainers(account.sessionToken, link, { action: "review", author: false })
      ).json(),
    );
    const decline = { action: "decline", requestId: crypto.randomUUID(), version: 1 };
    const shared = `/shared/${crypto.randomUUID()}/${crypto.randomUUID()}`;
    const status = async (response: Promise<Response>) => (await response).status;
    return {
      readLink: await status(explainers(credential, link)),
      review: await status(explainers(credential, link, { action: "review", author: false })),
      decline: await status(explainers(credential, link, decline)),
      approve: await status(explainers(credential, link, { action: "approve", ...reviewed })),
      search: await status(explainers(credential, "/search?q=Plan")),
      share: await status(explainers(credential, `/${id}/share`, {})),
      sharedAction: await status(explainers(credential, shared, {})),
      sharedComments: await status(explainers(credential, `${shared}/comments`)),
      listTokens: await status(listTokens(running, credential)),
      revokeToken: await status(revokeToken(running, credential, crypto.randomUUID())),
      createToken: await status(
        createToken(running, credential, { name: "Minted", expiresInDays: null }),
      ),
    };
  }
  return { running, account, pat, exchange, explainers, id, gateStatuses };
}

const ALL_REFUSED = {
  readLink: 403,
  review: 403,
  decline: 403,
  approve: 403,
  search: 403,
  share: 403,
  sharedAction: 403,
  sharedComments: 403,
  listTokens: 403,
  revokeToken: 403,
  createToken: 403,
};

it("refuses a JWT minted from a personal access token wherever the token itself is refused", async () => {
  const { running, pat, exchange, explainers, id, gateStatuses } = await setUp();
  const jwt = await exchange(pat.token);

  expect(await gateStatuses(pat.token)).toEqual(ALL_REFUSED);
  expect(await gateStatuses(jwt)).toEqual(ALL_REFUSED);

  // The exchange still serves the CLI: reads, product APIs, and the account lookup.
  expect((await explainers(jwt, `/${id}/versions/1`)).status).toBe(200);
  expect((await environments(running, jwt)).status).toBe(200);
  const session = await getSession(running, jwt);
  expect(session.status).toBe(200);
  expect(session.headers.get("set-auth-jwt")).toBeNull();
});

it("gives a JWT minted from a personal access token nothing an Account JWT lacks", async () => {
  const { running, account, pat, exchange } = await setUp();
  const jwt = await exchange(pat.token);
  const computer = createEnvironment();

  // The token itself may link a computer; a 15-minute JWT that outlives its revocation may not.
  expect((await link(running, { ...account, sessionToken: jwt }, computer)).status).toBe(403);
  expect((await link(running, { ...account, sessionToken: pat.token }, computer)).status).toBe(200);
  const renewed = await running.fetch("/api/auth/token", {
    headers: { Authorization: `Bearer ${jwt}` },
  });
  expect(renewed.status).toBe(403);
});

it("keeps session-minted Account JWTs working on the same routes, including set-auth-jwt", async () => {
  const { running, account, exchange, explainers, id, gateStatuses } = await setUp();
  const jwt = await exchange(account.sessionToken);
  const issued = (await getSession(running, account.sessionToken)).headers.get("set-auth-jwt");
  if (!issued) throw new Error("Expected a session to receive an Account JWT");

  for (const credential of [jwt, issued]) {
    const statuses = await gateStatuses(credential);
    expect(statuses).toMatchObject({
      readLink: 200,
      review: 200,
      search: 200,
      listTokens: 200,
      revokeToken: 200,
      createToken: 403,
    });
  }

  const path = `/${id}/public-link`;
  const review = publicLinkReview.parse(
    await (await explainers(jwt, path, { action: "review", author: false })).json(),
  );
  expect((await explainers(jwt, path, { action: "approve", ...review })).status).toBe(200);
});

it("treats an Account JWT without a known source as minted from a personal access token until it expires", async () => {
  const { running, account, exchange, gateStatuses } = await setUp();
  // Start from a genuine token so that only the source marker differs.
  const { credential_source: source, ...unmarked } = decodeJwt(
    await exchange(account.sessionToken),
  );
  expect(source).toBe("app_session");

  for (const claims of [unmarked, { ...unmarked, credential_source: "future" }]) {
    const jwt = await signWithTestKey(claims, "JWT");
    expect(await gateStatuses(jwt)).toEqual(ALL_REFUSED);
    expect((await environments(running, jwt)).status).toBe(200);
  }

  const expired = await signWithTestKey(
    { ...unmarked, exp: Math.floor(Date.now() / 1000) - 60 },
    "JWT",
  );
  const response = await getSession(running, expired);
  expect(response.status).toBe(401);
  expect(await response.json()).toMatchObject({ code: INVALID_ACCOUNT_TOKEN_CODE });
});
