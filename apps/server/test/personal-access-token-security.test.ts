import assert from "node:assert/strict";
import { sign } from "node:crypto";

import {
  accountTokenSchema,
  authErrorSchema,
  generatePersonalAccessToken,
  INVALID_PERSONAL_ACCESS_TOKEN_CODE,
  PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE,
  PERSONAL_ACCESS_TOKEN_LIMIT,
  PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE,
  personalAccessTokenListSchema,
  type CreatedPersonalAccessToken,
} from "@sigo/accounts/contract";
import { afterEach, describe, test } from "vitest";

import { createTestAccount } from "./accounts.ts";
import { createEnvironment, link, type TestEnvironment } from "./environments.ts";
import {
  bearer,
  created,
  createToken,
  environments,
  getSession,
  listTokens,
  revokeToken,
  signedIn,
} from "./personal-access-tokens.ts";
import type { TestService } from "./service.ts";

// Seam 1: personal access token hardening (ADR-0050) over the Service HTTP boundary. A leaked token must not take over or
// destroy the account, introduce devices, or be brute-forced; expiry, the active-token cap, lastUsedAt, account deletion,
// and signing out everywhere behave as specified.

const WEB = "https://web.test";
const MINUTE_MS = 60 * 1000;

function post(
  service: TestService,
  path: string,
  credential: string,
  body: unknown = {},
  ip?: string,
) {
  return service.fetch(`/api/auth${path}`, {
    method: "POST",
    headers: { ...bearer(credential), Origin: WEB, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    ...(ip === undefined ? {} : { ip }),
  });
}

async function errorCode(response: Response) {
  return authErrorSchema.parse(await response.json()).code;
}

async function listed(service: TestService, session: string) {
  const response = await listTokens(service, session);
  assert.equal(response.status, 200);
  return personalAccessTokenListSchema.parse(await response.json()).tokens;
}

async function lastUsedAt(service: TestService, session: string, id: string) {
  const token = (await listed(service, session)).find((entry) => entry.id === id);
  assert.ok(token);
  return token.lastUsedAt;
}

/** Polls until `accept` holds; lastUsedAt is written after the response, in `waitUntil`. */
async function eventually<T>(read: () => Promise<T>, accept: (value: T) => boolean) {
  const deadline = Date.now() + 5000;
  let value = await read();
  while (!accept(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    value = await read();
  }
  return value;
}

/** Moves a token's clock fields into the past, standing in for time passing. */
async function backdate(
  service: TestService,
  id: string,
  field: "expires_at" | "last_used_at",
  at: number,
) {
  await (
    await service.d1()
  )
    .prepare(`UPDATE personal_access_tokens SET ${field} = ? WHERE id = ?`)
    .bind(at, id)
    .run();
}

/** Brings the Host daemon online so Relay can admit browsers: answer the challenge with the environment key. */
async function connectHostDaemon(service: TestService, environment: TestEnvironment) {
  const response = await service.dispatchRelay(
    `/v1/environments/${environment.id}/companion?key=${environment.publicKey}`,
    { headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "sigo-v1", Origin: WEB } },
  );
  const socket = response.webSocket;
  assert.equal(response.status, 101);
  assert.ok(socket);
  const messages: string[] = [];
  const waiters: ((message: string) => void)[] = [];
  socket.addEventListener("message", ({ data }) => {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
    const waiter = waiters.shift();
    if (waiter) waiter(text);
    else messages.push(text);
  });
  socket.accept();
  const next = () =>
    messages.length > 0
      ? Promise.resolve(messages.shift() ?? "")
      : new Promise<string>((resolve) => waiters.push(resolve));
  const nonce = (await next()).slice("challenge ".length);
  const proof = sign(
    "sha256",
    Buffer.from(`Sigo relay v1 companion\0${environment.id}\0${nonce}`),
    { key: environment.signingKey, dsaEncoding: "ieee-p1363" },
  ).toString("base64url");
  socket.send(`proof ${proof}`);
  assert.equal(await next(), "ready");
  return socket;
}

/** Same token with one random character changed, so the checksum no longer matches. */
function withBadChecksum(token: string) {
  const index = token.length - 10;
  const swapped = token[index] === "A" ? "B" : "A";
  return token.slice(0, index) + swapped + token.slice(index + 1);
}

describe("personal access token hardening", () => {
  const services: TestService[] = [];
  afterEach(async () => {
    await Promise.all(services.splice(0).map((service) => service.dispose()));
  });

  async function start() {
    const context = await signedIn();
    services.push(context.service);
    const token = await created(context.service, context.session, {
      name: "script",
      expiresInDays: 30,
    });
    return { ...context, token };
  }

  test("a token cannot reach account, identity, session, or device management routes", async () => {
    const { service, session, accountId, token } = await start();
    const forbidden: [string, unknown][] = [
      ["/delete-user", {}],
      ["/link-social", { provider: "google", callbackURL: WEB }],
      ["/unlink-account", { providerId: "github" }],
      ["/change-email", { newEmail: "attacker@example.test" }],
      ["/update-user", { name: "attacker" }],
      ["/revoke-session", { token: session }],
      ["/revoke-sessions", {}],
      ["/revoke-other-sessions", {}],
      ["/sign-out", {}],
      ["/device/approve", { userCode: "ABCDEFGH" }],
      ["/device/deny", { userCode: "ABCDEFGH" }],
      ["/add-device-login/issue", {}],
    ];
    for (const [path, body] of forbidden) {
      const response = await post(service, path, token.token, body);
      assert.equal(response.status, 403, path);
      assert.equal(await errorCode(response), PERSONAL_ACCESS_TOKEN_FORBIDDEN_CODE, path);
    }
    const listSessions = await service.fetch("/api/auth/list-sessions", {
      headers: bearer(token.token),
    });
    assert.equal(listSessions.status, 403);

    // Nothing changed: the account, its name, the interactive session, and the token all still work.
    const sessionResponse = await getSession(service, session);
    assert.equal(sessionResponse.status, 200);
    const account = (await sessionResponse.json()) as { user: { id: string; name: string } };
    assert.equal(account.user.id, accountId);
    assert.notEqual(account.user.name, "attacker");
    assert.equal((await environments(service, token.token)).status, 200);
  });

  test("an expired token answers 401 and stays listed with its past expiry", async () => {
    const { service, session, token } = await start();
    const expiredAt = Date.now() - MINUTE_MS;
    await backdate(service, token.id, "expires_at", expiredAt);

    const rejected = await getSession(service, token.token);
    assert.equal(rejected.status, 401);
    assert.equal(await errorCode(rejected), INVALID_PERSONAL_ACCESS_TOKEN_CODE);
    assert.equal((await environments(service, token.token)).status, 401);
    assert.equal(
      (await service.fetch("/api/auth/token", { headers: bearer(token.token) })).status,
      401,
    );

    const [listedToken] = await listed(service, session);
    assert.equal(listedToken?.id, token.id);
    assert.equal(listedToken?.expiresAt, expiredAt);
  });

  test("malformed, bad-checksum, unknown, expired, and other-service tokens get one identical 401", async () => {
    const { service, session, token } = await start();
    const expired = await created(service, session, { name: "old", expiresInDays: 7 });
    await backdate(service, expired.id, "expires_at", Date.now() - MINUTE_MS);
    const other = await start();

    const candidates = {
      malformed: `sigo_pat_${"x".repeat(10)}`,
      checksum: withBadChecksum(token.token),
      unknown: generatePersonalAccessToken(),
      expired: expired.token,
      otherService: other.token.token,
    };
    const answers = new Set<string>();
    for (const [kind, candidate] of Object.entries(candidates)) {
      const response = await getSession(service, candidate, `203.0.113.${answers.size + 10}`);
      assert.equal(response.status, 401, kind);
      answers.add(await response.text());
      assert.equal(
        (await environments(service, candidate, `203.0.113.${answers.size + 50}`)).status,
        401,
        kind,
      );
    }
    assert.equal(answers.size, 1, [...answers].join("\n"));
    const [body] = answers;
    assert.equal(
      authErrorSchema.parse(JSON.parse(body ?? "{}")).code,
      INVALID_PERSONAL_ACCESS_TOKEN_CODE,
    );
  });

  test("invalid tokens are rate-limited per IP; valid tokens and other IPs are not", async () => {
    const { service, token } = await start();
    const attacker = "203.0.113.7";
    let status = 401;
    let attempts = 0;
    while (status === 401 && attempts < 100) {
      attempts += 1;
      status = (await getSession(service, generatePersonalAccessToken(), attacker)).status;
    }
    assert.equal(status, 429, `still ${status} after ${attempts} invalid tokens`);
    assert.ok(attempts > 5, `limited after only ${attempts} attempts`);
    // `/v1` routes share the limit, and the limited IP can no longer probe for valid tokens.
    assert.equal(
      (await environments(service, generatePersonalAccessToken(), attacker)).status,
      429,
    );

    // Another IP is unaffected, and valid traffic is never limited however busy it is.
    const ci = "198.51.100.20";
    assert.equal((await getSession(service, generatePersonalAccessToken(), ci)).status, 401);
    for (let request = 0; request < attempts + 5; request++)
      assert.equal(
        (await environments(service, token.token, ci)).status,
        200,
        `request ${request}`,
      );
  });

  test("unusable tokens on a forbidden route get the uniform 401 and count toward the rate limit", async () => {
    const { service, token } = await start();
    const attacker = "203.0.113.9";
    // A valid token on a forbidden route is refused with 403, and only valid tokens learn that.
    const forbidden = await post(service, "/update-user", token.token, { name: "x" }, attacker);
    assert.equal(forbidden.status, 403);

    const unknown = await post(
      service,
      "/update-user",
      generatePersonalAccessToken(),
      { name: "x" },
      attacker,
    );
    assert.equal(unknown.status, 401);
    assert.equal(await errorCode(unknown), INVALID_PERSONAL_ACCESS_TOKEN_CODE);

    let status = 401;
    let attempts = 1;
    while (status === 401 && attempts < 100) {
      attempts += 1;
      status = (
        await post(service, "/delete-user", `sigo_pat_${"x".repeat(attempts % 30)}`, {}, attacker)
      ).status;
    }
    assert.equal(status, 429, `still ${status} after ${attempts} invalid tokens`);
    // Once limited, the IP is refused even with a valid token: otherwise the limit would reveal which tokens are valid.
    assert.equal((await getSession(service, token.token, attacker)).status, 429);
    assert.equal((await post(service, "/update-user", token.token, {}, attacker)).status, 429);
  });

  test("lastUsedAt is written after use and at most once every five minutes", async () => {
    const { service, session, token } = await start();
    assert.equal(await lastUsedAt(service, session, token.id), null);

    const before = Date.now();
    assert.equal((await environments(service, token.token)).status, 200);
    const first = await eventually(
      () => lastUsedAt(service, session, token.id),
      (value) => value !== null,
    );
    assert.ok(first !== null && first >= before && first <= Date.now(), String(first));

    // Four minutes ago is still recent: the stored value is kept.
    const recent = Date.now() - 4 * MINUTE_MS;
    await backdate(service, token.id, "last_used_at", recent);
    assert.equal((await getSession(service, token.token)).status, 200);
    assert.equal(
      (await service.fetch("/api/auth/token", { headers: bearer(token.token) })).status,
      200,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(await lastUsedAt(service, session, token.id), recent);

    // Six minutes ago is stale: the next use refreshes it.
    const stale = Date.now() - 6 * MINUTE_MS;
    await backdate(service, token.id, "last_used_at", stale);
    const refreshedFrom = Date.now();
    assert.equal((await environments(service, token.token)).status, 200);
    const refreshed = await eventually(
      () => lastUsedAt(service, session, token.id),
      (value) => value !== stale,
    );
    assert.ok(refreshed !== null && refreshed >= refreshedFrom, String(refreshed));

    // Only the time is kept: no client IP or user agent is stored anywhere on the token.
    const row = await (
      await service.d1()
    )
      .prepare("SELECT * FROM personal_access_tokens WHERE id = ?")
      .bind(token.id)
      .first();
    assert.ok(row);
    assert.ok(
      !Object.keys(row).some((column) => /(^|_)ip(_|$)|address|agent/i.test(column)),
      Object.keys(row).join(),
    );
  });

  test("an account holds at most 50 unexpired tokens", async () => {
    const { service, session, token } = await start();
    const tokens: CreatedPersonalAccessToken[] = [token];
    while (tokens.length < PERSONAL_ACCESS_TOKEN_LIMIT)
      tokens.push(await created(service, session, { name: `t${tokens.length}`, expiresInDays: 7 }));
    assert.equal(PERSONAL_ACCESS_TOKEN_LIMIT, 50);

    const refused = await createToken(service, session, { name: "one more", expiresInDays: 7 });
    assert.equal(refused.status, 409);
    assert.equal(await errorCode(refused), PERSONAL_ACCESS_TOKEN_LIMIT_REACHED_CODE);
    assert.equal((await listed(service, session)).length, 50);

    // An expired token no longer counts, and neither does a revoked one.
    const [first, second] = tokens;
    assert.ok(first && second);
    await backdate(service, first.id, "expires_at", Date.now() - MINUTE_MS);
    await created(service, session, { name: "replaces expired", expiresInDays: 7 });
    assert.equal(
      (await createToken(service, session, { name: "full", expiresInDays: 7 })).status,
      409,
    );
    assert.equal((await revokeToken(service, session, second.id)).status, 200);
    await created(service, session, { name: "replaces revoked", expiresInDays: null });
  });

  test("deleting the account deletes its tokens", async () => {
    const { service, session, accountId, token } = await start();
    const deleted = await post(service, "/delete-user", session);
    assert.equal(deleted.status, 200, await deleted.clone().text());

    const rejected = await getSession(service, token.token);
    assert.equal(rejected.status, 401);
    assert.equal(await errorCode(rejected), INVALID_PERSONAL_ACCESS_TOKEN_CODE);
    const remaining = await (
      await service.d1()
    )
      .prepare("SELECT COUNT(*) AS count FROM personal_access_tokens WHERE account_id = ?")
      .bind(accountId)
      .first<{ count: number }>();
    assert.equal(remaining?.count, 0);
  });

  test("signing out everywhere ends account sessions but keeps tokens working", async () => {
    const { service, session, token } = await start();
    const revoked = await post(service, "/revoke-sessions", session);
    assert.equal(revoked.status, 200, await revoked.clone().text());

    assert.equal((await environments(service, session)).status, 401);
    assert.equal((await environments(service, token.token)).status, 200);
    assert.equal((await getSession(service, token.token)).status, 200);
    assert.equal(
      (await service.fetch("/api/auth/token", { headers: bearer(token.token) })).status,
      200,
    );
  });

  test("revoking another account's token answers exactly like revoking an unknown id", async () => {
    const mine = await start();
    const someoneElse = await createTestAccount(await mine.service.d1());
    const victim = await created(mine.service, someoneElse.sessionToken, {
      name: "victim",
      expiresInDays: 30,
    });

    const foreign = await revokeToken(mine.service, mine.session, victim.id);
    const unknown = await revokeToken(mine.service, mine.session, crypto.randomUUID());
    assert.equal(foreign.status, unknown.status);
    assert.equal(await foreign.text(), await unknown.text());
    assert.equal((await environments(mine.service, victim.token)).status, 200);
  });

  test("Relay accepts the account JWT a token exchanges for", async () => {
    const { service, accountId, token } = await start();
    const environment = createEnvironment();
    const linked = await link(
      service,
      { accountId, name: "pat", email: "pat@example.test", sessionToken: token.token },
      environment,
    );
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    const hostDaemon = await connectHostDaemon(service, environment);

    const issued = await service.fetch("/api/auth/token", { headers: bearer(token.token) });
    assert.equal(issued.status, 200);
    const { token: jwt } = accountTokenSchema.parse(await issued.json());

    const open = (credential: string) =>
      service.dispatchRelay(`/v1/environments/${environment.id}/browser`, {
        headers: {
          Upgrade: "websocket",
          "Sec-WebSocket-Protocol": `sigo-v1, ${credential}`,
          Origin: WEB,
        },
      });
    const accepted = await open(jwt);
    assert.equal(accepted.status, 101);
    accepted.webSocket?.accept();
    accepted.webSocket?.close(1000);
    // Control: the raw token itself is not a Relay credential.
    assert.equal((await open(token.token)).status, 401);
    hostDaemon.close(1000);
  });
});
