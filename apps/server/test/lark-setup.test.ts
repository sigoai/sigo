import { accountTokenSchema, checkServiceMetadata } from "@sigo/accounts/contract";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount, createTestSession, type TestAccount } from "./accounts.ts";
import { fakeLark } from "./fake-lark.ts";
import { bearer, created } from "./personal-access-tokens.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember, seedWorkspaces } from "./workspaces.ts";

let service: TestService;
let lark: ReturnType<typeof fakeLark>;
const id = crypto.randomUUID();
const path = "/v1/workspaces/" + id + "/lark";

afterEach(async () => service?.dispose());

async function setup(enabled = true, selfHosted = false) {
  lark = fakeLark();
  service = await startService({
    selfHosted,
    outbound: lark.outbound,
    origin: "https://sigo.example.test",
    bindings: {
      ...(enabled && { SIGO_LARK_ENABLED: "true" }),
      ...(selfHosted && {
        GITHUB_CLIENT_ID: "",
        GITHUB_CLIENT_SECRET: "",
        GOOGLE_CLIENT_ID: "",
        GOOGLE_CLIENT_SECRET: "",
      }),
    },
  });
  const db = await service.d1();
  const owner = await createTestAccount(db);
  await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
  return owner;
}

function settings(account: TestAccount, method = "GET", body?: unknown, suffix = "") {
  return service.fetch(path + suffix, {
    method,
    headers: {
      origin: service.webOrigin,
      authorization: "Bearer " + account.sessionToken,
      "content-type": "application/json",
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

test("Only the Owner can see setup or change it, with the Service's own redirect URL", async () => {
  const owner = await setup();
  expect(await (await settings(owner)).json()).toEqual({
    callback: "https://sigo.example.test/api/auth/callback/lark",
    address: "payments",
    app: null,
  });
  const db = await service.d1();
  for (const role of ["member", "guest"] as const) {
    const account = await createTestAccount(db);
    await addWorkspaceMember(db, id, account, { role });
    expect((await settings(account)).status).toBe(404);
    expect((await settings(account, "POST", {})).status).toBe(404);
  }
});

test("The browser handoff opens Lark settings on the configured Web origin", async () => {
  await setup();
  const path = "/v1/lark/verify?workspaceId=" + id;
  const response = await service.fetch(path + "&workspaceSettings=lark&next=https://other.test");
  expect(response.status).toBe(302);
  const url = new URL(z.url().parse(response.headers.get("location")));
  expect(url.origin).toBe(service.webOrigin);
  expect(url.pathname).toBe("/payments/tasks");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    service: service.origin.origin,
    workspaceSettings: "lark",
  });
  const verify = await service.fetch(path + "&workspaceSettings=members");
  expect(verify.headers.get("location")).not.toContain("workspaceSettings");
  const unknown = await service.fetch("/v1/lark/verify?workspaceId=" + crypto.randomUUID());
  expect(new URL(z.url().parse(unknown.headers.get("location"))).pathname).toBe("/workspaces");
});

async function exchange(sessionToken: string) {
  const response = await service.fetch("/api/auth/token", { headers: bearer(sessionToken) });
  expect(response.status).toBe(200);
  return accountTokenSchema.parse(await response.json()).token;
}

test("Desktop can read Lark settings with an Owner's app JWT but needs a session to write", async () => {
  const owner = await setup();
  const desktop = { ...owner, sessionToken: await exchange(owner.sessionToken) };
  const response = await settings(desktop);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    callback: "https://sigo.example.test/api/auth/callback/lark",
    address: "payments",
    app: null,
  });
  expect((await settings(desktop, "POST", credentials)).status).toBe(404);
  const { attempt, callback, cookie } = await start(owner);
  expect((await service.fetch(callback, { headers: { cookie } })).status).toBe(200);
  const confirm = { attempt, company: "Acme" };
  expect((await settings(desktop, "PUT", confirm)).status).toBe(404);
  expect((await settings(owner, "PUT", confirm)).status).toBe(200);
  expect((await settings(desktop, "GET", undefined, "/verification")).status).toBe(200);
  expect((await settings(desktop, "GET", undefined, "/changes")).status).toBe(200);
  lark.setSecret("rotated-key");
  expect((await settings(desktop, "PATCH", { secret: "rotated-key" })).status).toBe(404);
  expect((await settings(desktop, "PUT", { address: "acme" }, "/address")).status).toBe(404);
  expect((await settings(desktop, "PUT", { pending: [] }, "/verification")).status).toBe(404);
});

test("Lark settings hide the Workspace from non-Owners and non-app credentials", async () => {
  const owner = await setup();
  const db = await service.d1();
  const member = await createTestAccount(db);
  await addWorkspaceMember(db, id, member);
  const cli = await createTestSession(db, owner.accountId, undefined, false);
  const pat = await created(service, owner.sessionToken, { name: "Agent", expiresInDays: 7 });
  for (const sessionToken of [
    await exchange(member.sessionToken),
    cli,
    await exchange(cli),
    pat.token,
    await exchange(pat.token),
  ]) {
    expect((await settings({ ...owner, sessionToken })).status).toBe(404);
  }
});

test("A self-hosted Lark-only Service supports Web address sign-in and linking", async () => {
  const owner = await setup(true, true);
  const metadata = await (await service.fetch("/.well-known/sigo")).json();
  expect(metadata).toMatchObject({ providers: [], lark: true });
  expect(checkServiceMetadata(service.origin, metadata).ok).toBe(true);
  expect(checkServiceMetadata(service.origin, metadata, service.webOrigin).ok).toBe(true);
  expect(checkServiceMetadata(service.origin, metadata, "https://other.example").ok).toBe(false);

  const { attempt, callback, cookie } = await start(owner);
  expect((await service.fetch(callback, { headers: { cookie } })).status).toBe(200);
  expect((await settings(owner, "PUT", { attempt, company: "Acme" })).status).toBe(200);
  const address = "acme";
  expect(
    (
      await service.fetch("/v1/workspaces/" + id, {
        method: "PUT",
        headers: {
          authorization: "Bearer " + owner.sessionToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ address, version: 1 }),
      })
    ).status,
  ).toBe(200);
  const browser = "a".repeat(43);
  lark.setUser("ou_colleague");
  const colleague = await createTestAccount(await service.d1());
  const choice = await finishSignIn(await login({ address }, browser, colleague));
  expect(choice.get("lark")).toBe("choice");
  expect(await (await decide(choice.get("pending"), browser, "link", colleague)).json()).toEqual({
    linked: true,
    workspace: id,
  });
  const result = await finishSignIn(await login({ address }, browser));
  expect(result.get("workspace")).toBe(id);
  expect((await redeem(result.get("handoff"))).id).toBe(colleague.accountId);
});

async function preflight(method: string) {
  const response = await service.fetch(path, {
    method: "OPTIONS",
    headers: {
      origin: service.webOrigin,
      "access-control-request-method": method,
      "access-control-request-headers": "authorization, content-type",
    },
  });
  expect(response.status).toBe(204);
  expect(response.headers.get("access-control-allow-origin")).toBe(service.webOrigin);
  return response.headers.get("access-control-allow-methods")?.split(", ");
}

test("The Web app can replace the App Secret across origins", async () => {
  await setup();
  expect(await preflight("PATCH")).toContain("PATCH");
});

test("The Service hides Lark by default", async () => {
  const owner = await setup(false);
  expect(await preflight("GET")).toContain("GET");
  const response = await settings(owner);
  expect(response.status).toBe(404);
  expect(response.headers.get("access-control-allow-origin")).toBe(service.webOrigin);
  expect((await service.fetch("/api/auth/callback/lark")).status).toBe(404);
});

const credentials = { appId: "cli_example", secret: "test-application-key" };

async function start(owner: TestAccount) {
  const response = await settings(owner, "POST", credentials);
  expect(response.status).toBe(200);
  const { attempt, launch } = z
    .strictObject({ attempt: z.uuid(), launch: z.url() })
    .parse(await response.json());
  const url = new URL(launch);
  expect(url.origin).toBe(service.origin.origin);
  const redirect = await service.fetch(url.pathname + url.search);
  const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
  const authorize = z.url().parse(redirect.headers.get("location"));
  expect(authorize).not.toContain(credentials.secret);
  expect(new URL(authorize).searchParams.get("redirect_uri")).toBe(
    service.origin.origin + "/api/auth/callback/lark",
  );
  const callback = lark.authorize(authorize);
  return { attempt, callback, cookie };
}

test("Owner setup requires a recent sign-in at both launch and confirmation", async () => {
  const owner = await setup();
  const { attempt, callback, cookie } = await start(owner);
  expect((await service.fetch(callback, { headers: { cookie } })).status).toBe(200);
  const db = await service.d1();
  await db
    .prepare("UPDATE account_sessions SET created_at = ? WHERE token = ?")
    .bind(Date.now() - 25 * 60 * 60_000, owner.sessionToken)
    .run();
  for (const response of [
    await settings(owner, "POST", credentials),
    await settings(owner, "POST", { attempt }),
    await settings(owner, "PUT", { attempt, company: "Acme" }),
  ]) {
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ data: "sign_in_again" });
  }
  expect(await (await settings(owner)).json()).toMatchObject({ app: null });
  const methods = await service.fetch("/v1/account/sign-in-methods", {
    headers: { origin: service.webOrigin, authorization: "Bearer " + owner.sessionToken },
  });
  expect(await methods.json()).toMatchObject({ methods: [] });
});

test("Only a successful Owner sign-in and explicit company confirmation activate a Lark app", async () => {
  const owner = await setup();
  const { attempt, callback, cookie } = await start(owner);
  expect((await service.fetch(callback)).status).toBe(400);
  expect((await service.fetch(callback, { headers: { cookie: "unrelated=other" } })).status).toBe(
    400,
  );
  const response = await service.fetch(callback, { headers: { cookie } });
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(
    "Return to Workspace settings to confirm your company. You can close this tab.",
  );
  expect((await service.fetch(callback, { headers: { cookie } })).status).toBe(400);
  expect(await (await settings(owner)).json()).toMatchObject({ app: null });
  expect(await (await settings(owner, "GET", undefined, "?attempt=" + attempt)).json()).toEqual({
    status: "company",
    company: null,
    error: null,
  });
  const confirm = await settings(owner, "PUT", { attempt, company: "Acme" });
  expect(confirm.status).toBe(200);
  expect(await (await settings(owner)).json()).toEqual({
    callback: "https://sigo.example.test/api/auth/callback/lark",
    app: { appId: credentials.appId, company: "Acme" },
    address: "payments",
  });
  expect((await settings(owner, "PUT", { attempt, company: "Another" })).status).toBe(409);
});

test("Expired and cancelled attempts cannot connect an app", async () => {
  const owner = await setup();
  const { attempt, callback, cookie } = await start(owner);
  const db = await service.d1();
  // Advance the expiry fixture without waiting five minutes on the Worker clock.
  await db
    .prepare("UPDATE lark_attempts SET expires_at = ? WHERE id = ?")
    .bind(Date.now() - 1, attempt)
    .run();
  expect((await service.fetch(callback, { headers: { cookie } })).status).toBe(400);
  expect((await settings(owner, "PUT", { attempt, company: "Acme" })).status).toBe(409);
  const cancelled = await start(owner);
  const response = await settings(owner, "DELETE", { attempt: cancelled.attempt });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ cancelled: true });
  expect(
    (await service.fetch(cancelled.callback, { headers: { cookie: cancelled.cookie } })).status,
  ).toBe(400);
  expect(
    (await settings(owner, "PUT", { attempt: cancelled.attempt, company: "Acme" })).status,
  ).toBe(409);
  expect(await (await settings(owner)).json()).toMatchObject({ app: null });
});

test("Lark reports the missing setup step without echoing credentials", async () => {
  const owner = await setup();
  for (const [body, error] of [
    [{ ...credentials, appId: "cli_missing" }, "bad_id"],
    [{ ...credentials, secret: "incorrect" }, "bad_secret"],
  ] as const) {
    const response = await settings(owner, "POST", body);
    expect(await response.json()).toMatchObject({ data: error });
  }
  for (const [query, error] of [
    ["error_code=20029", "callback"],
    ["error=access_denied", "cancelled"],
    ["error=app_disabled", "disabled"],
  ] as const) {
    const { attempt, callback, cookie } = await start(owner);
    const url = new URL(callback, service.origin);
    url.searchParams.delete("code");
    const response = await service.fetch(url.pathname + url.search + "&" + query, {
      headers: { cookie },
    });
    expect(response.status).toBe(200);
    expect(await (await settings(owner, "GET", undefined, "?attempt=" + attempt)).json()).toEqual({
      status: "failed",
      error,
      company: null,
    });
  }
});

test("The same identity can confirm several Workspaces but cannot link to another Account", async () => {
  const owner = await setup();
  const db = await service.d1();
  const other = await createTestAccount(db, { email: "other@example.test" });
  const second = crypto.randomUUID();
  const third = crypto.randomUUID();
  await seedWorkspaces(db, owner, [{ id: second, name: "Other", key: "OTH" }]);
  await seedWorkspaces(db, other, [{ id: third, name: "Next", key: "NXT" }]);
  for (const [target, account] of [
    [id, owner],
    [second, owner],
    [third, other],
  ] as const) {
    const endpoint = "/v1/workspaces/" + target + "/lark";
    const headers = {
      authorization: "Bearer " + account.sessionToken,
      "content-type": "application/json",
    };
    const started = await service.fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(credentials),
    });
    const { attempt, launch } = z
      .object({ attempt: z.uuid(), launch: z.url() })
      .parse(await started.json());
    const redirect = await service.fetch(launch);
    const callback = lark.authorize(z.url().parse(redirect.headers.get("location")));
    const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
    expect((await service.fetch(callback, { headers: { cookie } })).status).toBe(200);
    const confirm = await service.fetch(endpoint, {
      method: "PUT",
      headers,
      body: JSON.stringify({ attempt, company: "Acme" }),
    });
    expect(confirm.status).toBe(account === owner ? 200 : 409);
    expect(await confirm.json()).toMatchObject(
      account === other ? { data: "identity_taken" } : { saved: true },
    );
  }
  lark.setSecret("rotated-key");
  expect(await (await settings(owner, "PATCH", { secret: "wrong-key" })).json()).toMatchObject({
    data: "bad_secret",
  });
  expect(await (await settings(owner, "PATCH", { secret: "rotated-key" })).json()).toEqual({
    saved: true,
  });
  expect(await (await settings(owner)).json()).toEqual({
    callback: "https://sigo.example.test/api/auth/callback/lark",
    app: { company: "Acme", appId: "cli_example" },
    address: "payments",
  });
});

test("An ownership transfer invalidates the previous Owner's pending authorization and confirmation", async () => {
  const owner = await setup();
  const db = await service.d1();
  const next = await createTestAccount(db);
  await addWorkspaceMember(db, id, next);
  const waiting = await start(owner);
  const ready = await start(owner);
  expect((await service.fetch(ready.callback, { headers: { cookie: ready.cookie } })).status).toBe(
    200,
  );
  const transfer = await service.fetch("/v1/workspaces/" + id + "/transfer", {
    method: "POST",
    headers: { authorization: "Bearer " + owner.sessionToken, "content-type": "application/json" },
    body: JSON.stringify({ toAccountId: next.accountId }),
  });
  const { id: transferId } = z.object({ id: z.string() }).parse(await transfer.json());
  const accepted = await service.fetch("/v1/workspaces/" + id + "/transfer/accept", {
    method: "POST",
    headers: { authorization: "Bearer " + next.sessionToken, "content-type": "application/json" },
    body: JSON.stringify({ transferId }),
  });
  expect(accepted.status).toBe(200);
  expect(
    (await service.fetch(waiting.callback, { headers: { cookie: waiting.cookie } })).status,
  ).toBe(400);
  expect((await settings(owner, "PUT", { attempt: ready.attempt, company: "Acme" })).status).toBe(
    404,
  );
  expect((await settings(next, "PUT", { attempt: ready.attempt, company: "Acme" })).status).toBe(
    409,
  );
  expect(await (await settings(next)).json()).toMatchObject({ app: null });
});

test("A fresh browser link invalidates the previous launch and its callback", async () => {
  const owner = await setup();
  const old = await start(owner);
  const renewed = await settings(owner, "POST", { attempt: old.attempt });
  const { launch, attempt } = z
    .object({ launch: z.url(), attempt: z.uuid() })
    .parse(await renewed.json());
  expect((await service.fetch(old.callback, { headers: { cookie: old.cookie } })).status).toBe(400);
  const redirect = await service.fetch(launch);
  expect((await service.fetch(launch)).status).toBe(400);
  const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
  const callback = lark.authorize(z.url().parse(redirect.headers.get("location")));
  expect((await service.fetch(callback, { headers: { cookie: old.cookie } })).status).toBe(400);
  expect((await service.fetch(callback, { headers: { cookie } })).status).toBe(200);
  expect((await settings(owner, "PUT", { attempt, company: "Acme" })).status).toBe(200);
});

async function connected() {
  const owner = await setup();
  const { attempt, callback, cookie } = await start(owner);
  expect((await service.fetch(callback, { headers: { cookie } })).status).toBe(200);
  expect((await settings(owner, "PUT", { attempt, company: "Acme" })).status).toBe(200);
  const link = await service.fetch("/v1/workspaces/" + id + "/invite-link", {
    method: "PUT",
    headers: { authorization: "Bearer " + owner.sessionToken, "content-type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  const { token } = z.object({ token: z.string() }).parse(await link.json());
  return { owner, token };
}

function login(target: string | { address: string }, browser: string, account?: TestAccount) {
  return service.fetch("/v1/lark/login", {
    method: "POST",
    headers: {
      origin: service.webOrigin,
      "content-type": "application/json",
      ...(account && { authorization: "Bearer " + account.sessionToken }),
    },
    body: JSON.stringify({
      ...(typeof target === "string" ? { token: target } : target),
      browser,
      ...(account && { link: true }),
    }),
  });
}

async function signIn(token: string, browser: string) {
  return finishSignIn(await login(token, browser));
}

async function finishSignIn(response: Response) {
  expect(response.status).toBe(200);
  const { launch } = z.object({ launch: z.url() }).parse(await response.json());
  expect(new URL(launch).origin).toBe(service.origin.origin);
  const redirect = await service.fetch(launch);
  const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
  const authorize = z.url().parse(redirect.headers.get("location"));
  expect(new URL(authorize).searchParams.get("redirect_uri")).toBe(
    service.origin.origin + "/api/auth/callback/lark",
  );
  const callback = lark.authorize(authorize);
  const result = await service.fetch(callback, { headers: { cookie } });
  const target = new URL(z.url().parse(result.headers.get("location")));
  expect(target.origin).toBe(service.webOrigin);
  expect(target.searchParams.get("service")).toBe(service.origin.origin);
  return new URLSearchParams(target.hash.slice(1));
}

async function redeem(handoff: string | null) {
  const response = await service.fetch("/api/auth/one-time-token/verify", {
    method: "POST",
    headers: { origin: service.webOrigin, "content-type": "application/json" },
    body: JSON.stringify({ token: z.string().parse(handoff) }),
  });
  expect(response.status).toBe(200);
  const bearer = z.string().parse(response.headers.get("set-auth-token"));
  const session = await service.fetch("/api/auth/get-session", {
    headers: { authorization: "Bearer " + bearer },
  });
  return z
    .object({ user: z.object({ id: z.string(), email: z.string(), name: z.string() }) })
    .parse(await session.json()).user;
}

test("A phone can claim a Lark sign-in once, only with its own proof", async () => {
  const { owner, token } = await connected();
  const mobile = "a".repeat(43);
  const login = await service.fetch("/v1/lark/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token, mobile }),
  });
  const { launch, attempt } = z
    .object({ launch: z.url(), attempt: z.uuid() })
    .parse(await login.json());
  const redirect = await service.fetch(launch);
  const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
  const callback = await service.fetch(
    lark.authorize(z.url().parse(redirect.headers.get("location"))),
    { headers: { cookie } },
  );
  expect(callback.headers.get("location")).toBe("sigo://lark?attempt=" + attempt);
  const claim = (proof: string) =>
    service.fetch("/v1/lark/decision", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ attempt, mobile: proof }),
    });
  expect((await claim("b".repeat(43))).status).toBe(409);
  const result = z.object({ handoff: z.string() }).parse(await (await claim(mobile)).json());
  expect((await redeem(result.handoff)).id).toBe(owner.accountId);
  expect((await claim(mobile)).status).toBe(409);
});

test.each(["create", "link"])(
  "The browser can choose %s for a phone without receiving its session",
  async (action) => {
    const { owner, token } = await connected();
    const mobile = "a".repeat(43);
    lark.setUser("ou_unknown");
    const login = await service.fetch("/v1/lark/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, mobile }),
    });
    const attempt = z.object({ attempt: z.uuid() }).parse(await login.clone().json()).attempt;
    const choice = await finishSignIn(login);
    expect(choice.get("mobile")).toBe(attempt);
    expect(choice.get("browser")).not.toBe(mobile);
    const response = await decide(
      choice.get("pending"),
      z.string().parse(choice.get("browser")),
      action,
      owner,
    );
    expect(await response.json()).toEqual({ mobile: attempt, workspace: id });
    const claim = await service.fetch("/v1/lark/decision", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ attempt, mobile }),
    });
    const account = await redeem(
      z.object({ handoff: z.string() }).parse(await claim.json()).handoff,
    );
    expect(account.id === owner.accountId).toBe(action === "link");
  },
);

test.each(["web", "mobile"])(
  "A %s verification conflict offers a proof-bound switch to the Lark Account",
  async (client) => {
    const { owner } = await connected();
    const other = await createTestAccount(await service.d1());
    await addWorkspaceMember(await service.d1(), id, other);
    const proof = "b".repeat(43);
    const mobile = client === "mobile";
    const start = await service.fetch("/v1/lark/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + other.sessionToken,
        ...(!mobile && { origin: service.webOrigin }),
      },
      body: JSON.stringify({ workspaceId: id, link: true, [mobile ? "mobile" : "browser"]: proof }),
    });
    const { launch } = z.object({ launch: z.url() }).parse(await start.json());
    const redirect = await service.fetch(launch);
    const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
    const callback = await service.fetch(
      lark.authorize(z.url().parse(redirect.headers.get("location"))),
      {
        headers: { cookie },
      },
    );
    const back = new URL(z.url().parse(callback.headers.get("location")));
    const result = mobile ? back.searchParams : new URLSearchParams(back.hash.slice(1));
    expect(result.get("lark")).toBe("conflict");
    expect(result.has("handoff")).toBe(false);
    const pending = result.get("pending");
    const choose = (action: string, key: string) =>
      service.fetch("/v1/lark/decision", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(!mobile && { origin: service.webOrigin }),
        },
        body: JSON.stringify({ pending, action, [mobile ? "mobile" : "browser"]: key }),
      });
    expect((await choose("switch", "a".repeat(43))).status).toBe(409);
    const switched = await choose("switch", proof);
    expect(switched.status).toBe(200);
    const signed = mobile
      ? await service.fetch("/v1/lark/decision", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ attempt: result.get("attempt"), mobile: proof }),
        })
      : switched;
    const { handoff } = z.object({ handoff: z.string() }).parse(await signed.json());
    expect((await redeem(handoff)).id).toBe(owner.accountId);
    expect((await choose("switch", proof)).status).toBe(409);
  },
);

test("A linked colleague uses the regular Web handoff without another choice", async () => {
  const { owner, token } = await connected();
  const result = await signIn(token, "a".repeat(43));
  expect((await redeem(result.get("handoff"))).id).toBe(owner.accountId);
});

async function decide(
  pending: string | null,
  browser: string,
  action: string,
  account?: TestAccount,
) {
  return service.fetch("/v1/lark/decision", {
    method: "POST",
    headers: {
      origin: service.webOrigin,
      "content-type": "application/json",
      ...(account && { authorization: "Bearer " + account.sessionToken }),
    },
    body: JSON.stringify({ pending, browser, action }),
  });
}

test("An unknown colleague must choose, even with a matching email. Only one tab can create an Account", async () => {
  const { owner, token } = await connected();
  const existing = await createTestAccount(await service.d1(), { email: "other@example.test" });
  lark.setUser("ou_new");
  const browser = "b".repeat(43);
  const result = await signIn(token, browser);
  expect(result.get("lark")).toBe("choice");
  expect(result.get("company")).toBe("Acme");
  expect(result.has("handoff")).toBe(false);
  const pending = result.get("pending");
  expect((await decide(pending, "a".repeat(43), "create")).status).toBe(409);
  expect((await signIn(token, browser)).get("lark")).toBe("choice");
  const responses = await Promise.all([
    decide(pending, browser, "create"),
    decide(pending, browser, "create"),
  ]);
  expect(responses.map((response) => response.status).sort((a, b) => a - b)).toEqual([200, 409]);
  const data = await responses.find((response) => response.ok)?.json();
  const account = await redeem(z.object({ handoff: z.string() }).parse(data).handoff);
  expect(account.id).not.toBe(existing.accountId);
  expect(account.email).toBe("");
  const invitation = await service.fetch("/v1/workspaces/" + id + "/invitations", {
    method: "POST",
    headers: { authorization: "Bearer " + owner.sessionToken, "content-type": "application/json" },
    body: JSON.stringify({ emails: [account.id + "@lark-sub.invalid"], role: "member" }),
  });
  expect(await invitation.json()).toMatchObject({ results: [{ status: "invalidEmail" }] });
  expect((await redeem((await signIn(token, browser)).get("handoff"))).id).toBe(account.id);
});

test.each([
  ["  Leen  ", "Leen"],
  ["\u6797\u6069", "\u6797\u6069"],
  [undefined, "Lark"],
  ["   ", "Lark"],
  ["a".repeat(257), "Lark"],
  [42, "Lark"],
])("A new Account takes its name from Lark: %j becomes %j", async (name, expected) => {
  const { token } = await connected();
  const browser = "b".repeat(43);
  lark.setUser("ou_named", "tenant_acme", name);
  const choice = await signIn(token, browser);
  const response = await decide(choice.get("pending"), browser, "create");
  const { handoff } = z.object({ handoff: z.string() }).parse(await response.json());
  expect((await redeem(handoff)).name).toBe(expected);
});

test("An existing app session links explicitly. A competing link can only switch to the rightful Account", async () => {
  const { owner, token } = await connected();
  const other = await createTestAccount(await service.d1(), {
    name: "Ada",
    email: "other@example.test",
  });
  const browser = "b".repeat(43);
  lark.setUser("ou_other");
  const first = (await signIn(token, browser)).get("pending");
  const second = (await signIn(token, browser)).get("pending");
  expect((await decide(first, browser, "link")).status).toBe(401);
  expect(await (await decide(first, browser, "link", other)).json()).toEqual({
    linked: true,
    workspace: id,
  });
  expect((await decide(first, browser, "link", owner)).status).toBe(409);
  const conflict = await (await decide(second, browser, "link", owner)).json();
  const parsed = z.object({ conflict: z.literal("Ada"), pending: z.string() }).parse(conflict);
  expect((await decide(second, browser, "switch")).status).toBe(409);
  const switched = await (await decide(parsed.pending, browser, "switch")).json();
  expect((await redeem(z.object({ handoff: z.string() }).parse(switched).handoff)).id).toBe(
    other.accountId,
  );
  expect((await redeem((await signIn(token, browser)).get("handoff"))).id).toBe(other.accountId);
});

test("A different company cannot sign in, even with the Owner's open ID", async () => {
  const { token } = await connected();
  lark.setUser("ou_ada", "tenant_other");
  const result = await signIn(token, "b".repeat(43));
  expect(Object.fromEntries(result)).toEqual({ lark: "mismatch", company: "Acme" });
});

test("A pending choice expires and a cancelled authorization can be retried", async () => {
  const { token } = await connected();
  lark.setUser("ou_new");
  const browser = "b".repeat(43);
  const choice = await signIn(token, browser);
  const db = await service.d1();
  // Advance the expiry fixture without waiting three minutes on the Worker clock.
  await db
    .prepare("UPDATE lark_attempts SET expires_at = ? WHERE intent = 'login'")
    .bind(Date.now() - 1)
    .run();
  expect((await decide(choice.get("pending"), browser, "create")).status).toBe(409);
  const start = await login(token, browser);
  const { launch } = z.object({ launch: z.url() }).parse(await start.json());
  const redirect = await service.fetch(launch);
  const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
  const callback = new URL(
    lark.authorize(z.url().parse(redirect.headers.get("location"))),
    service.origin,
  );
  callback.searchParams.delete("code");
  callback.searchParams.set("error", "access_denied");
  const cancelled = await service.fetch(callback.href, { headers: { cookie } });
  expect(new URL(z.url().parse(cancelled.headers.get("location"))).hash).toBe("#lark=cancelled");
  expect((await signIn(token, browser)).get("lark")).toBe("choice");
});

test("The Service limits login starts without stopping people who come back from Lark", async () => {
  await setup();
  const headers = {
    origin: service.webOrigin,
    "cf-connecting-ip": "192.0.2.1",
    "content-type": "application/json",
  };
  for (let n = 0; n < 31; n++) {
    const login = await service.fetch("/v1/lark/login", {
      method: "POST",
      headers,
      body: JSON.stringify({ token: "unknown", browser: "a".repeat(43) }),
    });
    const callback = await service.fetch("/api/auth/callback/lark", { headers });
    expect(login.status).toBe(n < 30 ? 404 : 429);
    expect(callback.status).toBe(400);
  }
});
