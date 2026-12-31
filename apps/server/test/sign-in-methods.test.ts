import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount } from "./accounts.ts";
import { fakeGitHub } from "./fake-github.ts";
import { fakeLark } from "./fake-lark.ts";
import { CookieJar, startService, type TestService } from "./service.ts";
import { signInOnWeb } from "./web-sign-in.ts";
import { addWorkspaceMember, seedWorkspaces } from "./workspaces.ts";

const path = "/v1/account/sign-in-methods";
let service: TestService;
const github = fakeGitHub();

afterEach(async () => service?.dispose());

function request(token: string, method = "GET", body?: unknown) {
  return service.fetch(path, {
    method,
    headers: {
      origin: service.webOrigin,
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

const list = z.object({
  methods: z.array(
    z.object({
      id: z.string(),
      provider: z.string(),
      impacts: z.array(z.object({ id: z.string(), name: z.string() })),
    }),
  ),
  available: z.array(z.string()),
  lark: z.array(z.object({ id: z.string(), name: z.string() })),
});

test("A Web session lists its methods, offers configured alternatives and cannot remove the last one", async () => {
  service = await startService({
    outbound: github.outbound,
    bindings: { SIGO_LARK_ENABLED: "true" },
  });
  const token = await signInOnWeb(service, github);
  const response = await request(token);
  expect(response.status).toBe(200);
  const data = list.parse(await response.json());
  expect(data.methods).toEqual([{ id: expect.any(String), provider: "github", impacts: [] }]);
  expect(data.available).toEqual(["google"]);
  const removed = await request(token, "DELETE", { id: data.methods[0]?.id, impacts: [] });
  expect(removed.status).toBe(409);
  expect(await removed.json()).toEqual({ code: "last_method" });
  expect((await request("invalid")).status).toBe(401);
  const cli = await createTestAccount(await service.d1(), { appSession: false });
  expect((await request(cli.sessionToken)).status).toBe(401);
});

async function setup(email: string) {
  service = await startService({
    outbound: github.outbound,
    bindings: { SIGO_LARK_ENABLED: "true" },
  });
  const db = await service.d1();
  const account = await createTestAccount(db, { email });
  const id = crypto.randomUUID();
  await seedWorkspaces(db, account, [{ id, name: "Payments", key: "PAY" }]);
  await db
    .prepare(
      "INSERT INTO lark_apps (id, region, app_id, tenant_key, company, encrypted_secret) VALUES (?, 'lark', 'cli_example', 'tenant', 'Acme', 'example')",
    )
    .bind(crypto.randomUUID())
    .run();
  await db
    .prepare(
      "INSERT INTO lark_identities (account_id, region, app_id, open_id) VALUES (?, 'lark', 'cli_example', 'ou_account')",
    )
    .bind(account.accountId)
    .run();
  await db
    .prepare(
      "INSERT INTO workspace_lark_apps (workspace_id,connection_id) SELECT ?,id FROM lark_apps",
    )
    .bind(id)
    .run();
  return account;
}

async function link(token: string, beforeCallback?: () => Promise<void>, mobile = false) {
  const response = mobile
    ? await service.fetch(path, {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ provider: "github", mobile: true }),
      })
    : await request(token, "POST", { provider: "github" });
  expect(response.status).toBe(200);
  const { launch } = z.object({ launch: z.url() }).parse(await response.json());
  const jar = new CookieJar();
  const started = await service.fetch(launch);
  jar.store(started);
  const authorize = new URL(z.url().parse(started.headers.get("location")));
  expect(authorize.origin).toBe("https://github.com");
  expect((await service.fetch(launch)).status).toBe(409);
  const callback = new URL(z.url().parse(authorize.searchParams.get("redirect_uri")));
  callback.searchParams.set("code", github.authorize());
  callback.searchParams.set("state", z.string().parse(authorize.searchParams.get("state")));
  await beforeCallback?.();
  const result = await service.fetch(callback.href, { headers: { cookie: jar.header() } });
  expect(result.status).toBe(302);
  const target = new URL(z.url().parse(result.headers.get("location")));
  expect(mobile ? target.href : target.origin).toBe(
    mobile ? "sigo://lark-method?methodResult=added" : service.webOrigin,
  );
  return target.searchParams.get("methodResult");
}

test("A phone links a provider to its active Account and returns without a session in the URL", async () => {
  const account = await setup("placeholder@lark-sub.invalid");
  expect(await link(account.sessionToken, undefined, true)).toBe("added");
  expect(list.parse(await (await request(account.sessionToken)).json()).methods).toMatchObject([
    { provider: "github" },
    { provider: "lark" },
  ]);
});

test("A verified provider replaces a placeholder and signs in to the same Account", async () => {
  const account = await setup("placeholder@lark-sub.invalid");
  expect(await link(account.sessionToken)).toBe("added");
  const token = await signInOnWeb(service, github);
  const response = await service.fetch("/api/auth/get-session", {
    headers: { authorization: "Bearer " + token },
  });
  expect(await response.json()).toMatchObject({
    user: { id: account.accountId, email: "ada@example.test", emailVerified: true },
  });
  const data = list.parse(await (await request(token)).json());
  expect(data.methods.map((item) => item.provider).sort()).toEqual(["github", "lark"]);
  const removed = await request(token, "DELETE", {
    id: data.methods.find((item) => item.provider === "github")?.id,
    impacts: [],
  });
  expect(removed.status).toBe(204);
  await expect(signInOnWeb(service, github)).rejects.toThrow(
    "sign-in should hand a one-time token to Web",
  );
});

test("A claimed email stays with its Account and a claimed identity cannot be linked elsewhere", async () => {
  const account = await setup("placeholder@lark-sub.invalid");
  const db = await service.d1();
  const owner = await createTestAccount(db, { email: "ADA@example.test" });
  const result = await link(account.sessionToken);
  const signedIn = await signInOnWeb(service, github);
  const response = await service.fetch("/api/auth/get-session", {
    headers: { authorization: "Bearer " + signedIn },
  });
  expect(await response.json()).toMatchObject({ user: { id: account.accountId, email: "" } });
  expect(result).toBe("email_taken");
  expect(await link(owner.sessionToken)).toBe("identity_taken");
  expect(list.parse(await (await request(owner.sessionToken)).json()).methods).toEqual([]);
});

test("Concurrent removals leave a usable sign-in method", async () => {
  const account = await setup("placeholder@lark-sub.invalid");
  expect(await link(account.sessionToken)).toBe("added");
  const data = list.parse(await (await request(account.sessionToken)).json());
  const outcomes = await Promise.all(
    data.methods.map(({ id }) => request(account.sessionToken, "DELETE", { id, impacts: [] })),
  );
  expect(outcomes.map((response) => response.status).sort((a, b) => a - b)).toEqual([204, 409]);
  expect(list.parse(await (await request(account.sessionToken)).json()).methods).toHaveLength(1);
});

test("An old session can read methods but cannot add or remove them, even via better-auth", async () => {
  const account = await setup("placeholder@lark-sub.invalid");
  const db = await service.d1();
  await db
    .prepare("UPDATE account_sessions SET created_at = ? WHERE account_id = ?")
    .bind(Date.now() - 25 * 60 * 60_000, account.accountId)
    .run();
  const data = await (await request(account.sessionToken)).json();
  expect(data).toMatchObject({ fresh: false });
  for (const [method, body] of [
    ["POST", { provider: "github" }],
    ["DELETE", { id: "any", impacts: [] }],
  ] as const) {
    const result = await request(account.sessionToken, method, body);
    expect(result.status).toBe(403);
    expect(await result.json()).toEqual({ code: "sign_in_again" });
  }
  for (const path of ["link-social", "unlink-account"]) {
    const response = await service.fetch("/api/auth/" + path, {
      method: "POST",
      headers: {
        origin: service.webOrigin,
        authorization: "Bearer " + account.sessionToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({ provider: "github", providerId: "github" }),
    });
    expect(response.status).toBe(403);
  }
});

test("Sign-in methods work without Lark and offer nothing of it", async () => {
  service = await startService({ outbound: github.outbound });
  const response = await request(await signInOnWeb(service, github));
  expect(response.status).toBe(200);
  const data = await response.json();
  expect(data).toMatchObject({
    methods: [{ provider: "github" }],
    available: ["google"],
    lark: [],
  });
  expect(data).not.toHaveProperty("larkAddress");
});

test("The callback rejects a session that became stale while signing in", async () => {
  const account = await setup("placeholder@lark-sub.invalid");
  const db = await service.d1();
  expect(
    await link(account.sessionToken, async () => {
      await db
        .prepare("UPDATE account_sessions SET created_at = ? WHERE account_id = ?")
        .bind(Date.now() - 25 * 60 * 60_000, account.accountId)
        .run();
    }),
  ).toBe("sign_in_again");
  expect(list.parse(await (await request(account.sessionToken)).json()).methods).toHaveLength(1);
});

test("Removing Lark requires the current impact list and pauses only the affected Member", async () => {
  const lark = fakeLark();
  service = await startService({
    origin: "https://sigo.example.test",
    outbound: (request) =>
      request.url.includes("larksuite.com") ? lark.outbound(request) : github.outbound(request),
    bindings: { SIGO_LARK_ENABLED: "true" },
  });
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const token = await signInOnWeb(service, github);
  const member = z
    .object({ user: z.object({ id: z.string(), email: z.string(), name: z.string() }) })
    .parse(
      await (
        await service.fetch("/api/auth/get-session", {
          headers: { authorization: "Bearer " + token },
        })
      ).json(),
    ).user;
  const id = crypto.randomUUID();
  const endpoint = "/v1/workspaces/" + id;
  await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
  await addWorkspaceMember(db, id, { ...member, accountId: member.id, sessionToken: token });
  const call = (path: string, sessionToken: string, method = "GET", body?: object) =>
    service.fetch(path, {
      headers: {
        origin: service.webOrigin,
        authorization: "Bearer " + sessionToken,
        "content-type": "application/json",
      },
      method,
      ...(body && { body: JSON.stringify(body) }),
    });
  async function authorize(response: Response) {
    const { launch } = z.object({ launch: z.url() }).parse(await response.json());
    const redirect = await service.fetch(launch);
    const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
    return service.fetch(lark.authorize(z.url().parse(redirect.headers.get("location"))), {
      headers: { cookie },
    });
  }
  const setup = await call(endpoint + "/lark", owner.sessionToken, "POST", {
    appId: "cli_example",
    secret: "test-application-key",
  });
  const { attempt } = z.object({ attempt: z.uuid() }).parse(await setup.clone().json());
  expect((await authorize(setup)).status).toBe(200);
  expect(
    (await call(endpoint + "/lark", owner.sessionToken, "PUT", { attempt, company: "Acme" }))
      .status,
  ).toBe(200);
  expect(list.parse(await (await request(token)).json()).lark).toEqual([{ id, name: "Payments" }]);
  const browser = "x".repeat(43);
  lark.setUser("ou_member");
  const result = await authorize(
    await call("/v1/lark/login", token, "POST", { workspaceId: id, browser, link: true }),
  );
  const pending = new URLSearchParams(
    new URL(z.url().parse(result.headers.get("location"))).hash.slice(1),
  ).get("pending");
  expect(
    (await call("/v1/lark/decision", token, "POST", { pending, browser, action: "link" })).status,
  ).toBe(200);
  expect(
    (await call(endpoint + "/lark/verification", owner.sessionToken, "PUT", { pending: [] }))
      .status,
  ).toBe(200);
  const methods = list.parse(await (await request(token)).json());
  const method = methods.methods.find((item) => item.provider === "lark");
  expect(method?.impacts).toEqual([{ id, name: "Payments" }]);
  expect((await request(token, "DELETE", { id: method?.id, impacts: [] })).status).toBe(409);
  expect((await call(endpoint, token)).status).toBe(200);
  expect((await request(token, "DELETE", { id: method?.id, impacts: [id] })).status).toBe(204);
  expect((await call(endpoint, token)).status).toBe(404);
  expect((await call(endpoint, owner.sessionToken)).status).toBe(200);
  expect(
    list.parse(await (await request(token)).json()).methods.map((item) => item.provider),
  ).toEqual(["github"]);
});

test("Desktop opens Sign-in methods at the configured Web origin without sharing a credential", async () => {
  const service = await startService({ bindings: { SIGO_LARK_ENABLED: "true" } });
  try {
    const response = await service.fetch("/v1/account/sign-in-methods/browser");
    const target = new URL(z.url().parse(response.headers.get("location")));
    expect(target.origin).toBe(service.webOrigin);
    expect(target.searchParams.get("settings")).toBe("methods");
    expect(target.searchParams.get("service")).toBe(service.origin.origin);
  } finally {
    await service.dispose();
  }
});

test("A deleted Workspace's app cannot be the only reason to remove a working sign-in", async () => {
  const account = await setup("placeholder@lark-sub.invalid");
  expect(await link(account.sessionToken)).toBe("added");
  const data = list.parse(await (await request(account.sessionToken)).json());
  const db = await service.d1();
  const ws = await db.prepare("SELECT id FROM workspaces").first<{ id: string }>();
  expect(
    (
      await service.fetch("/v1/workspaces/" + ws?.id, {
        method: "DELETE",
        headers: {
          authorization: "Bearer " + account.sessionToken,
          "content-type": "application/json",
        },
        body: JSON.stringify({ version: 1 }),
      })
    ).status,
  ).toBe(200);
  expect(await (await request(account.sessionToken)).json()).toMatchObject({
    methods: [{ provider: "github" }],
  });
  const result = await request(account.sessionToken, "DELETE", {
    id: data.methods.find((item) => item.provider === "github")?.id,
    impacts: [],
  });
  expect(result.status).toBe(409);
});
