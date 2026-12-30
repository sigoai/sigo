import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { fakeLark } from "./fake-lark.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember, seedWorkspaces } from "./workspaces.ts";

let service: TestService;
const id = crypto.randomUUID();
const path = "/v1/workspaces/" + id;
const verification = path + "/lark/verification";
const lark = fakeLark(["cli_example", "cli_next"]);
afterEach(async () => service?.dispose());

function request(account: TestAccount, endpoint: string, method = "GET", body?: unknown) {
  return service.fetch(endpoint, {
    method,
    headers: {
      origin: service.webOrigin,
      authorization: "Bearer " + account.sessionToken,
      "content-type": "application/json",
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

async function authorize(response: Response) {
  const { launch } = z.object({ launch: z.url() }).parse(await response.json());
  const redirect = await service.fetch(launch);
  const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
  const callback = lark.authorize(z.url().parse(redirect.headers.get("location")));
  return service.fetch(callback, { headers: { cookie } });
}

async function start(interruptPausedRoster = false) {
  lark.setUser("ou_ada");
  service = await startService({
    interruptPausedRoster,
    outbound: lark.outbound,
    origin: "https://sigo.example.test",
    bindings: { SIGO_LARK_ENABLED: "true" },
  });
}

async function connect(owner: TestAccount, workspaceId: string) {
  const setup = await request(owner, "/v1/workspaces/" + workspaceId + "/lark", "POST", {
    appId: "cli_example",
    secret: "test-application-key",
  });
  const attempt = z.object({ attempt: z.uuid() }).parse(await setup.clone().json()).attempt;
  expect((await authorize(setup)).status).toBe(200);
  expect(
    (
      await request(owner, "/v1/workspaces/" + workspaceId + "/lark", "PUT", {
        attempt,
        company: "Acme",
      })
    ).status,
  ).toBe(200);
}

async function sweep(time: number) {
  const worker = await service.miniflare.getWorker();
  return worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date(time) });
}

const settings = path + "/lark";
const changes = settings + "/changes";
const address = "acme";
const browser = "a".repeat(43);

async function workspace() {
  await start();
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const member = await createTestAccount(db);
  await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
  await addWorkspaceMember(db, id, member);
  await connect(owner, id);
  await request(owner, settings + "/address", "PUT", { address });
  const enabled = await request(owner, verification, "PUT", { pending: [member.accountId] });
  const { deadline } = z.object({ deadline: z.int() }).parse(await enabled.json());
  const { connection } = z
    .object({ connection: z.uuid() })
    .parse(await (await request(owner, changes)).json());
  return { owner, member, deadline, connection };
}

async function signIn(target = address) {
  const login = await service.fetch("/v1/lark/login", {
    method: "POST",
    headers: { origin: service.webOrigin, "content-type": "application/json" },
    body: JSON.stringify({ address: target, browser }),
  });
  const callback = await authorize(login);
  return new URLSearchParams(
    new URL(z.url().parse(callback.headers.get("location"))).hash.slice(1),
  );
}

test("Turning verification off restores paused Members without turning off sign-in", async () => {
  const { owner, member, deadline, connection } = await workspace();
  await sweep(deadline);
  expect((await request(member, path)).status).toBe(404);
  const change = { action: "disable", connection };
  expect((await request(member, changes, "POST", change)).status).toBe(404);
  expect((await request(owner, changes, "POST", change)).status).toBe(200);
  expect((await request(member, path)).status).toBe(200);
  expect(await (await request(member, "/v1/lark/access")).json()).toEqual({ workspaces: [] });
  expect(await (await request(owner, verification)).json()).toMatchObject({
    enabled: false,
    deadline: null,
  });
  expect((await signIn()).has("handoff")).toBe(true);
  await sweep(deadline + 300000);
  expect((await request(member, path)).status).toBe(200);
});

test("Replacement keeps the original app until confirmation and gives Members a new deadline", async () => {
  const { owner, member, deadline, connection } = await workspace();
  const replace = { appId: "cli_next", secret: "test-application-key", replace: connection };
  lark.setUser("ou_member");
  const first = await signIn();
  expect(
    (
      await request(member, "/v1/lark/decision", "POST", {
        pending: first.get("pending"),
        browser,
        action: "link",
      })
    ).status,
  ).toBe(200);
  lark.setUser("ou_owner_next", "tenant_other");
  const wrong = await request(owner, settings, "POST", replace);
  const { attempt: failed } = z.object({ attempt: z.uuid() }).parse(await wrong.clone().json());
  expect((await authorize(wrong)).status).toBe(200);
  expect(await (await request(owner, settings + "?attempt=" + failed)).json()).toMatchObject({
    status: "failed",
    error: "wrong_company",
  });
  lark.setUser("ou_ada");
  expect((await signIn()).has("handoff")).toBe(true);
  const setup = await request(owner, settings, "POST", replace);
  const { attempt } = z.object({ attempt: z.uuid() }).parse(await setup.clone().json());
  const confirm = { attempt, company: "Acme", replace: connection };
  expect((await request(owner, settings, "PUT", confirm)).status).toBe(409);
  lark.setUser("ou_owner_next");
  expect((await authorize(setup)).status).toBe(200);
  lark.setUser("ou_ada");
  expect((await signIn()).has("handoff")).toBe(true);
  const started = Date.now();
  expect((await request(owner, settings, "PUT", confirm)).status).toBe(200);
  expect(await (await request(member, "/v1/account/sign-in-methods")).json()).toMatchObject({
    methods: [],
  });
  expect((await request(owner, settings, "PUT", confirm)).status).toBe(409);
  expect(await (await request(owner, settings)).json()).toMatchObject({
    app: { appId: "cli_next", company: "Acme" },
  });
  const review = await (await request(owner, verification)).json();
  const { deadline: next } = z.object({ deadline: z.int() }).parse(review);
  expect(next).toBeGreaterThanOrEqual(started + 7 * 86400000);
  expect(next).toBeGreaterThan(deadline);
  expect(review).toMatchObject({ enabled: true, members: [{ status: "pending" }] });
  await sweep(deadline);
  expect((await request(member, path)).status).toBe(200);
  lark.setUser("ou_member_next");
  const choice = await signIn();
  expect(choice.get("lark")).toBe("choice");
  expect(
    (
      await request(member, "/v1/lark/decision", "POST", {
        pending: choice.get("pending"),
        browser,
        action: "link",
      })
    ).status,
  ).toBe(200);
  const handoff = (await signIn()).get("handoff");
  const redeemed = await service.fetch("/api/auth/one-time-token/verify", {
    method: "POST",
    headers: { origin: service.webOrigin, "content-type": "application/json" },
    body: JSON.stringify({ token: handoff }),
  });
  const session = await service.fetch("/api/auth/get-session", {
    headers: { authorization: "Bearer " + redeemed.headers.get("set-auth-token") },
  });
  expect(await session.json()).toMatchObject({ user: { id: member.accountId } });
  await sweep(next);
  expect((await request(member, path)).status).toBe(200);
  expect(await (await request(owner, verification)).json()).toMatchObject({
    members: [{ accountId: member.accountId, status: "verified" }],
  });
});

test("Removal shows the people at risk, warns them and can be cancelled until the deadline", async () => {
  const { owner, member, connection } = await workspace();
  const methods = "/v1/account/sign-in-methods";
  const remove = { action: "remove", connection, atRisk: 1 };
  expect(await (await request(owner, changes)).json()).toMatchObject({ atRisk: 1, removeAt: null });
  expect((await request(owner, changes, "POST", { ...remove, atRisk: 0 })).status).toBe(409);
  const started = Date.now();
  const { removeAt } = z
    .object({ removeAt: z.int() })
    .parse(await (await request(owner, changes, "POST", remove)).json());
  expect(removeAt).toBeGreaterThanOrEqual(started + 7 * 86400000);
  expect(await (await request(owner, methods)).json()).toMatchObject({
    ending: [{ name: "Payments", removeAt }],
  });
  expect(await (await request(member, methods)).json()).toMatchObject({ ending: [] });
  expect((await signIn()).has("handoff")).toBe(true);
  expect(
    (await request(owner, changes, "POST", { action: "cancel", connection, removeAt })).status,
  ).toBe(200);
  expect(await (await request(owner, methods)).json()).toMatchObject({ ending: [] });
  await sweep(removeAt);
  expect((await signIn()).has("handoff")).toBe(true);
  const second = z
    .object({ removeAt: z.int() })
    .parse(await (await request(owner, changes, "POST", remove)).json());
  await sweep(second.removeAt - 1);
  expect((await signIn()).has("handoff")).toBe(true);
  await sweep(second.removeAt);
  await sweep(second.removeAt + 300000);
  expect(await (await request(owner, settings)).json()).toMatchObject({ app: null, address });
  expect((await request(member, path)).status).toBe(200);
  expect(await (await request(member, "/v1/lark/access")).json()).toEqual({ workspaces: [] });
  expect(await (await request(owner, methods)).json()).toMatchObject({ ending: [] });
  expect((await request(owner, "/v1/lark/login", "POST", { address, browser })).status).toBe(404);
});

test("Sign-in and automatic joining stop at the removal deadline before the sweep", async () => {
  const { owner, connection } = await workspace();
  await request(owner, verification, "PATCH", { autoJoin: true });
  const link = await request(owner, path + "/invite-link", "PUT", { enabled: true });
  const { token } = z.object({ token: z.string() }).parse(await link.json());
  const login = (body: object) => request(owner, "/v1/lark/login", "POST", body);
  const launch = await login({ address, browser });
  lark.setUser("ou_colleague");
  const choice = await signIn();
  const removed = await request(owner, changes, "POST", {
    action: "remove",
    connection,
    atRisk: 1,
  });
  expect(removed.status).toBe(200);
  expect(await (await login({ token })).json()).toEqual({ available: true });
  const db = await service.d1();
  await db
    .prepare("UPDATE workspace_lark_apps SET remove_at = ? WHERE workspace_id = ?")
    .bind(Date.now(), id)
    .run();
  expect(await (await login({ token })).json()).toEqual({ available: false });
  expect(await (await login({ address })).json()).toEqual({ available: false });
  expect((await login({ workspaceId: id, browser })).status).toBe(404);
  expect((await authorize(launch)).status).toBe(400);
  const decision = await request(owner, "/v1/lark/decision", "POST", {
    pending: choice.get("pending"),
    browser,
    action: "create",
  });
  expect(decision.status).toBe(409);
  expect(await (await request(owner, "/v1/account/sign-in-methods")).json()).toMatchObject({
    ending: [],
    methods: [],
  });
  expect(await (await request(owner, verification)).json()).toMatchObject({
    members: [{ status: "pending" }],
  });
});

test("Removing one binding leaves another Workspace using the same app available", async () => {
  const { owner, connection } = await workspace();
  const second = crypto.randomUUID();
  await seedWorkspaces(await service.d1(), owner, [{ id: second, name: "Books", key: "BKS" }]);
  await connect(owner, second);
  await request(owner, "/v1/workspaces/" + second + "/lark/address", "PUT", { address: "books" });
  expect(await (await request(owner, changes)).json()).toMatchObject({ atRisk: 0 });
  const removed = await request(owner, changes, "POST", {
    action: "remove",
    connection,
    atRisk: 0,
  });
  const { removeAt } = z.object({ removeAt: z.int() }).parse(await removed.json());
  await sweep(removeAt);
  expect((await signIn("books")).has("handoff")).toBe(true);
  expect(
    await (await request(owner, "/v1/workspaces/" + second + "/lark/changes")).json(),
  ).toMatchObject({ atRisk: 1 });
  const db = await service.d1();
  expect(
    await db.prepare("SELECT id FROM lark_apps WHERE id=?").bind(connection).first(),
  ).toBeNull();
});

test("Deleting a Workspace reserves its address and removes unusable sign-in methods", async () => {
  const { owner } = await workspace();
  const db = await service.d1();
  const second = crypto.randomUUID();
  await seedWorkspaces(db, owner, [{ id: second, name: "Books", key: "BKS" }]);
  expect((await request(owner, path, "DELETE", { version: 1 })).status).toBe(200);
  expect(
    (await request(owner, "/v1/workspaces/" + second + "/lark/address", "PUT", { address })).status,
  ).toBe(409);
  expect((await request(owner, "/v1/lark/login", "POST", { address, browser })).status).toBe(404);
});

test("Account deletion removes its Lark identity without removing the Workspace app", async () => {
  const { owner, member } = await workspace();
  lark.setUser("ou_member");
  const choice = await signIn();
  expect(
    (
      await request(member, "/v1/lark/decision", "POST", {
        pending: choice.get("pending"),
        browser,
        action: "link",
      })
    ).status,
  ).toBe(200);
  expect((await signIn()).has("handoff")).toBe(true);
  expect((await request(member, "/api/auth/delete-user", "POST", {})).status).toBe(200);
  expect((await signIn()).get("lark")).toBe("choice");
  expect(await (await request(owner, settings)).json()).toMatchObject({
    app: { appId: "cli_example" },
  });
});
