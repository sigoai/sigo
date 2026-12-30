import { TASK_SYNC_COLLECTIONS, createTaskOptimistically } from "@sigo/tasks/client";
import { openWorkspaceSyncSession } from "@sigo/workspaces/client";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { createEnvironment, link, signedRequest } from "./environments.ts";
import { fakeLark } from "./fake-lark.ts";
import { startService, type TestService } from "./service.ts";
import { createMiniflareConnector, createMiniflareFetch } from "./workspace-tasks-helpers.ts";
import { addWorkspaceMember, seedWorkspaces } from "./workspaces.ts";

let service: TestService;
const id = crypto.randomUUID();
const path = "/v1/workspaces/" + id;
const verification = path + "/lark/verification";
const lark = fakeLark();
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

async function prepareVerification(member: TestAccount, token?: string) {
  const browser = "a".repeat(43);
  lark.setUser("ou_member");
  const login = await request(
    member,
    "/v1/lark/login",
    "POST",
    token ? { token, browser } : { workspaceId: id, browser },
  );
  expect(login.status).toBe(200);
  const callback = await authorize(login);
  const pending = new URLSearchParams(
    new URL(z.url().parse(callback.headers.get("location"))).hash.slice(1),
  ).get("pending");
  return () => request(member, "/v1/lark/decision", "POST", { pending, browser, action: "link" });
}

async function verify(member: TestAccount, token?: string) {
  const decide = await prepareVerification(member, token);
  return decide();
}

test("Only the Owner can review the affected Members and enable a confirmed app", async () => {
  await start();
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const member = await createTestAccount(db);
  const guest = await createTestAccount(db);
  const other = crypto.randomUUID();
  await seedWorkspaces(db, owner, [
    { id, name: "Payments", key: "PAY" },
    { id: other, name: "Other", key: "OTH" },
  ]);
  await addWorkspaceMember(db, other, member);
  const computer = createEnvironment();
  expect((await link(service, member, computer)).status).toBe(200);
  const presence = "/v1/environments/" + computer.id + "/bot-presence";
  const snapshot = JSON.stringify({
    snapshotSeq: 1,
    keyId: "env-key-1",
    ciphertext: Buffer.from("opaque-presence-snapshot").toString("base64url"),
    updatedAt: Date.now(),
  });
  expect((await signedRequest(service, computer, "PUT", presence, snapshot)).status).toBe(200);
  await addWorkspaceMember(db, id, member);
  await addWorkspaceMember(db, id, guest, { role: "guest" });
  expect((await request(owner, verification, "PUT", { pending: [] })).status).toBe(409);
  await connect(owner, id);
  expect((await request(member, verification)).status).toBe(404);
  const review = await request(owner, verification);
  expect(await review.json()).toMatchObject({
    enabled: false,
    members: [{ accountId: member.accountId, status: "pending" }],
  });
  expect((await request(owner, verification, "PUT", { pending: [] })).status).toBe(409);
  const started = Date.now();
  const enabled = await request(owner, verification, "PUT", { pending: [member.accountId] });
  expect(enabled.status).toBe(200);
  const { deadline } = z.object({ deadline: z.number() }).parse(await enabled.json());
  expect(deadline).toBeGreaterThanOrEqual(started + 7 * 86400000);
  expect(deadline).toBeLessThanOrEqual(Date.now() + 7 * 86400000);
  expect((await request(member, path)).status).toBe(200);
  expect(await (await request(member, "/v1/lark/access")).json()).toMatchObject({
    workspaces: [{ id, deadline, company: "Acme", status: "pending" }],
  });
  await sweep(deadline - 1);
  expect((await request(member, path)).status).toBe(200);
  await sweep(deadline);
  await sweep(deadline + 300000);
  expect((await request(member, path)).status).toBe(404);
  expect((await request(guest, path)).status).toBe(200);
  expect((await request(member, "/v1/workspaces/" + other)).status).toBe(200);
  expect(await (await request(member, "/v1/account/environments")).json()).toMatchObject({
    environments: [{ id: computer.id }],
  });
  expect(await (await request(member, presence)).json()).toMatchObject({ snapshotSeq: 1 });
  expect(await (await request(owner, "/v1/workspaces/inbox")).json()).toMatchObject({
    notifications: [{ kind: "member_paused", actorName: member.name }],
  });
  expect((await request(owner, path)).status).toBe(200);
  expect(await (await request(member, "/v1/lark/access")).json()).toMatchObject({
    workspaces: [{ id, deadline, company: "Acme", status: "paused", key: "PAY" }],
  });
  expect((await verify(member)).status).toBe(200);
  const browser = await service.fetch("/v1/lark/verify?workspaceId=" + id, { redirect: "manual" });
  const target = new URL(z.url().parse(browser.headers.get("location")));
  expect(target.origin).toBe(service.webOrigin);
  expect(target.searchParams.get("workspaces")).toBe(id);
  expect(target.searchParams.get("service")).toBe(service.origin.origin);
  expect(await (await request(owner, verification)).json()).toMatchObject({
    members: [{ status: "verified" }],
  });
  expect((await request(member, path)).status).toBe(200);
  expect(await (await request(member, "/v1/lark/access")).json()).toEqual({ workspaces: [] });
});

test("A failed pause leaves the next Workspace's deadline enforceable in the same sweep", async () => {
  await start();
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const second = crypto.randomUUID();
  await seedWorkspaces(db, owner, [
    { id, name: "Payments", key: "PAY" },
    { id: second, name: "Other", key: "OTH" },
  ]);
  const first = await createTestAccount(db, { accountId: "00000000-0000-4000-8000-000000000001" });
  const next = await createTestAccount(db, { accountId: "00000000-0000-4000-8000-000000000002" });
  await addWorkspaceMember(db, id, first);
  await addWorkspaceMember(db, second, next);
  for (const [workspaceId, member] of [
    [id, first],
    [second, next],
  ] as const) {
    await connect(owner, workspaceId);
    const response = await request(
      owner,
      "/v1/workspaces/" + workspaceId + "/lark/verification",
      "PUT",
      {
        pending: [member.accountId],
      },
    );
    expect(response.status).toBe(200);
  }
  await db
    .prepare(`CREATE TRIGGER block_pause BEFORE UPDATE OF paused ON workspace_memberships
    WHEN NEW.workspace_id = '${id}' AND NEW.paused = 1
    BEGIN SELECT RAISE(ABORT, 'Simulated failure'); END`)
    .run();
  const time = Date.now() + 7 * 86400000;
  await sweep(time).catch(() => undefined);
  expect((await request(next, "/v1/workspaces/" + second)).status).toBe(404);
  expect((await request(first, path)).status).toBe(200);
  await db.prepare("DROP TRIGGER block_pause").run();
  await sweep(time + 300000);
  expect((await request(first, path)).status).toBe(404);
});

test("An interrupted roster push still closes the paused Member's live socket", async () => {
  await start(true);
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const member = await createTestAccount(db);
  await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
  await addWorkspaceMember(db, id, member);
  await connect(owner, id);
  const enabled = await request(owner, verification, "PUT", { pending: [member.accountId] });
  const { deadline } = z.object({ deadline: z.number() }).parse(await enabled.json());
  const reasons: string[] = [];
  const session = openWorkspaceSyncSession({
    workspaceId: id,
    serviceOrigin: service.origin.origin,
    getToken: () => member.sessionToken,
    collections: TASK_SYNC_COLLECTIONS,
    connectWebSocket: createMiniflareConnector(service),
    fetch: createMiniflareFetch(service),
    onAccessRevoked: (reason) => reasons.push(reason),
  });
  try {
    await session.ready;
    await createTaskOptimistically(session, {
      title: "Reassign after pause",
      assignee: { kind: "member", accountId: member.accountId },
    }).confirmed;
    await sweep(deadline).catch(() => undefined);
    expect((await request(member, path)).status).toBe(404);
    await expect.poll(() => reasons, { timeout: 12000 }).toEqual(["member_paused"]);
  } finally {
    session.close();
  }
  expect((await request(owner, path)).status).toBe(200);
  const removed = await request(owner, path + "/members/" + member.accountId, "DELETE", {
    reassignTasksTo: owner.accountId,
  });
  expect(await removed.json()).toEqual({ removed: true });
  expect(await (await request(member, "/v1/lark/access")).json()).toEqual({ workspaces: [] });
});

test("An existing login with the same app and company satisfies verification immediately", async () => {
  await start();
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const member = await createTestAccount(db);
  await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
  await addWorkspaceMember(db, id, member);
  await connect(owner, id);
  const invite = await request(owner, path + "/invite-link", "PUT", { enabled: true });
  const { token } = z.object({ token: z.string() }).parse(await invite.json());
  expect((await verify(member, token)).status).toBe(200);
  expect(await (await request(owner, verification)).json()).toMatchObject({
    members: [{ accountId: member.accountId, status: "verified" }],
  });
  expect((await request(owner, verification, "PUT", { pending: [] })).status).toBe(200);
  await sweep(Date.now() + 7 * 86400000);
  expect((await request(member, path)).status).toBe(200);
  expect(await (await request(member, "/v1/lark/access")).json()).toEqual({ workspaces: [] });
});

test("A verification racing the deadline leaves access restored after both finish", async () => {
  await start();
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const member = await createTestAccount(db);
  await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
  await addWorkspaceMember(db, id, member);
  await connect(owner, id);
  const enabled = await request(owner, verification, "PUT", { pending: [member.accountId] });
  const { deadline } = z.object({ deadline: z.number() }).parse(await enabled.json());
  const decide = await prepareVerification(member);
  const [decision] = await Promise.all([decide(), sweep(deadline)]);
  expect(decision.status).toBe(200);
  expect((await request(member, path)).status).toBe(200);
  expect(await (await request(owner, verification)).json()).toMatchObject({
    members: [{ accountId: member.accountId, status: "verified" }],
  });
});
