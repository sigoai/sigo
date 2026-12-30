import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { fakeLark } from "./fake-lark.ts";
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
    bindings: enabled ? { SIGO_LARK_ENABLED: "true" } : {},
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

test("The self-hosted Worker uses its own callback throughout authorization", async () => {
  const owner = await setup(true, true);
  const { callback, cookie } = await start(owner);
  expect((await service.fetch(callback, { headers: { cookie } })).status).toBe(200);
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
  expect((await settings(owner, "DELETE", undefined, "?attempt=" + cancelled.attempt)).status).toBe(
    200,
  );
  expect(
    (await service.fetch(cancelled.callback, { headers: { cookie: cancelled.cookie } })).status,
  ).toBe(400);
});

test("Lark reports the missing setup step without echoing credentials", async () => {
  const owner = await setup();
  for (const [body, error] of [
    [{ ...credentials, appId: "cli_missing" }, "bad_id"],
    [{ ...credentials, secret: "incorrect" }, "bad_secret"],
  ] as const) {
    const response = await settings(owner, "POST", body);
    expect(await response.json()).toEqual({ error });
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
    expect(await confirm.json()).toEqual(
      account === other ? { error: "identity_taken" } : { saved: true },
    );
  }
  lark.setSecret("rotated-key");
  expect(await (await settings(owner, "PATCH", { secret: "wrong-key" })).json()).toEqual({
    error: "bad_secret",
  });
  expect(await (await settings(owner, "PATCH", { secret: "rotated-key" })).json()).toEqual({
    saved: true,
  });
  expect(await (await settings(owner)).json()).toEqual({
    callback: "https://sigo.example.test/api/auth/callback/lark",
    app: { company: "Acme", appId: "cli_example" },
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
