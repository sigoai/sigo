import { TASK_SYNC_COLLECTIONS, createTaskOptimistically } from "@sigo/tasks/client";
import { openWorkspaceSyncSession } from "@sigo/workspaces/client";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { createEnvironment, link, signedRequest } from "./environments.ts";
import { fakeLark } from "./fake-lark.ts";
import { certifyGrantChange } from "./grant-fixtures.ts";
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

async function start(interruptPausedRoster = false, recordEmail = false) {
  lark.setUser("ou_ada");
  service = await startService({
    interruptPausedRoster,
    ...(recordEmail && { email: "recording" as const }),
    outbound: lark.outbound,
    origin: "https://sigo.example.test",
    bindings: { SIGO_LARK_ENABLED: "true" },
  });
}

async function connect(owner: TestAccount, workspaceId: string, autoJoin?: true) {
  const setup = await request(owner, "/v1/workspaces/" + workspaceId + "/lark", "POST", {
    appId: "cli_example",
    secret: "test-application-key",
  });
  const attempt = z.object({ attempt: z.uuid() }).parse(await setup.clone().json()).attempt;
  expect((await authorize(setup)).status).toBe(200);
  const saved = await request(owner, "/v1/workspaces/" + workspaceId + "/lark", "PUT", {
    attempt,
    company: "Acme",
    ...(autoJoin && { autoJoin }),
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ saved: true, ...(autoJoin && { autoJoin }) });
}

async function sweep(time: number) {
  const worker = await service.miniflare.getWorker();
  return worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date(time) });
}

async function prepareVerification(member: TestAccount, token?: string, address?: string) {
  const browser = "a".repeat(43);
  lark.setUser("ou_member");
  const login = await request(
    member,
    "/v1/lark/login",
    "POST",
    token ? { token, browser } : address ? { address, browser } : { workspaceId: id, browser },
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
  const browser = await service.fetch("/v1/lark/verify?workspaceId=" + id);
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

test("A Member Invite link requires Lark verification before admission", async () => {
  const { owner, colleague } = await verifiedWorkspace();
  const invite = await request(owner, path + "/invite-link", "PUT", { enabled: true });
  const { token } = z.object({ token: z.string() }).parse(await invite.json());
  const join = () => request(colleague, "/v1/workspaces/invite-link/join", "POST", { token });
  expect((await join()).status).toBe(403);
  expect((await request(colleague, path)).status).toBe(404);
  expect((await verify(colleague, token)).status).toBe(200);
  expect((await join()).status).toBe(200);
  expect((await request(colleague, path)).status).toBe(200);
  expect(await (await request(owner, verification)).json()).toMatchObject({
    members: [{ accountId: colleague.accountId, status: "verified" }],
  });
});

async function verifiedWorkspace(recordEmail = false) {
  await start(false, recordEmail);
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const colleague = await createTestAccount(db);
  await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
  await connect(owner, id);
  expect(
    (await request(owner, path + "/lark/address", "PUT", { address: "payments" })).status,
  ).toBe(200);
  const review = await request(owner, verification, "PUT", { pending: [] });
  expect(review.status).toBe(200);
  return { owner, colleague, review };
}

async function verifyAddress(colleague: TestAccount) {
  const decide = await prepareVerification(colleague, undefined, "payments");
  return decide();
}

test("A blocked Member invitation stays pending, and a Guest invitation needs no Lark proof", async () => {
  const { owner, colleague } = await verifiedWorkspace();
  const guest = await createTestAccount(await service.d1());
  const invite = async (person: TestAccount, role: "member" | "guest") => {
    const created = await request(owner, path + "/invitations", "POST", {
      emails: [person.email],
      role,
    });
    const { results } = z
      .object({ results: z.array(z.object({ invitation: z.object({ id: z.string() }) })) })
      .parse(await created.json());
    return () =>
      request(person, "/v1/workspaces/invitations/accept", "POST", {
        invitationId: results[0]?.invitation.id,
      });
  };
  const accept = await invite(colleague, "member");
  expect((await accept()).status).toBe(403);
  const acceptGuest = await invite(guest, "guest");
  expect(await (await acceptGuest()).json()).toMatchObject({ workspace: { role: "guest" } });
  expect((await verifyAddress(colleague)).status).toBe(200);
  expect(await (await accept()).json()).toMatchObject({ workspace: { role: "member" } });
});

test.each(["inviteLink", "invitation"] as const)(
  "A signed-in colleague can verify for an Access request from an ended %s without learning the Workspace ID",
  async (kind) => {
    const { owner, colleague } = await verifiedWorkspace(kind === "invitation");
    let token: string;
    if (kind === "inviteLink") {
      const link = await request(owner, path + "/invite-link", "PUT", { enabled: true });
      token = z.object({ token: z.string() }).parse(await link.json()).token;
      await request(owner, path + "/invite-link", "PUT", { enabled: false });
    } else {
      const invite = await request(owner, path + "/invitations", "POST", {
        emails: [colleague.email],
        role: "member",
      });
      const { results } = z
        .object({ results: z.tuple([z.object({ invitation: z.object({ id: z.string() }) })]) })
        .parse(await invite.json());
      const link = z.url().parse((await service.sentEmails())[0]?.links[0]);
      token = new URL(link).pathname.split("/").at(-1) ?? "";
      await request(owner, path + "/invitations/" + results[0].invitation.id + "/revoke", "POST");
    }
    const ask = () =>
      request(colleague, "/v1/workspaces/access-requests", "POST", { target: { kind, token } });
    expect((await ask()).status).toBe(403);
    expect(await (await request(colleague, "/v1/lark/login", "POST", { token })).json()).toEqual({
      available: false,
    });
    const browser = "a".repeat(43);
    const launch = await request(colleague, "/v1/lark/login", "POST", {
      token,
      browser,
      verify: true,
    });
    expect(launch.status).toBe(200);
    lark.setUser("ou_colleague");
    const callback = await authorize(launch);
    const params = new URLSearchParams(
      new URL(z.url().parse(callback.headers.get("location"))).hash.slice(1),
    );
    const pending = params.get("pending");
    const link = (person: TestAccount) =>
      request(person, "/v1/lark/decision", "POST", { pending, browser, action: "link" });
    expect((await link(owner)).status).toBe(409);
    expect(await (await link(colleague)).json()).toEqual({ linked: true });
    expect((await request(colleague, path)).status).toBe(404);
    const created = await ask();
    expect(created.status).toBe(201);
    expect(await created.text()).not.toContain(id);
  },
);

test("A verified colleague without an invitation requests access by default and joins after approval", async () => {
  const { owner, colleague, review } = await verifiedWorkspace();
  const ask = () =>
    request(colleague, "/v1/workspaces/access-requests", "POST", {
      target: { kind: "workspace", workspaceId: id },
    });
  expect((await ask()).status).toBe(403);
  expect(await review.json()).toMatchObject({ autoJoin: false });
  expect((await verify(colleague)).status).toBe(200);
  expect((await request(colleague, path)).status).toBe(404);
  const result = await ask();
  expect(result.status).toBe(201);
  const access = z.object({ id: z.string() }).parse(await result.json());
  expect(
    (
      await request(owner, path + "/access-requests/" + access.id + "/approve", "POST", {
        role: "member",
      })
    ).status,
  ).toBe(200);
  expect((await request(colleague, path)).status).toBe(200);
  expect(await (await request(colleague, "/v1/lark/access")).json()).toEqual({ workspaces: [] });
});

test.each(["promotion", "transfer"])(
  "A %s gives the new Member a full week even after the original deadline",
  async (change) => {
    await start();
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const other = await createTestAccount(db);
    await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
    await addWorkspaceMember(db, id, other, { role: change === "transfer" ? "member" : "guest" });
    await connect(owner, id);
    const transfer = async (from: TestAccount, to: TestAccount) => {
      expect(
        (await request(from, path + "/transfer", "POST", { toAccountId: to.accountId })).status,
      ).toBe(201);
      expect((await request(to, path + "/transfer/accept", "POST", {})).status).toBe(200);
    };
    // The person who connected the app has already verified. Transfer first to
    // exercise an Owner who inherited the Workspace without signing in to Lark.
    if (change === "transfer") await transfer(owner, other);
    const enabled = await request(change === "transfer" ? other : owner, verification, "PUT", {
      pending: [],
    });
    const old = z.object({ deadline: z.int() }).parse(await enabled.json());
    const startTime = Date.now();
    const promote = async () => {
      if (change === "transfer") {
        await transfer(other, owner);
        return;
      }
      const response = await request(owner, path + "/members/" + other.accountId + "/role", "PUT", {
        role: "member",
      });
      expect(response.status).toBe(200);
    };
    await promote();
    const member = other;
    const currentOwner = owner;
    const access = await request(member, "/v1/lark/access");
    const { workspaces } = z
      .object({ workspaces: z.tuple([z.object({ deadline: z.int() })]) })
      .parse(await access.json());
    const deadline = workspaces[0].deadline;
    expect(deadline).toBeGreaterThan(old.deadline);
    expect(deadline).toBeGreaterThanOrEqual(startTime + 7 * 86400000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + 7 * 86400000);
    await sweep(deadline - 1);
    expect((await request(member, path)).status).toBe(200);
    await sweep(deadline);
    expect((await request(member, path)).status).toBe(404);
    expect(await (await request(member, "/v1/lark/access")).json()).toMatchObject({
      workspaces: [{ id, deadline, status: "paused" }],
    });
    expect((await request(currentOwner, path)).status).toBe(200);
    expect((await verify(member)).status).toBe(200);
    expect((await request(member, path)).status).toBe(200);
  },
);

test("Only an Owner can enable automatic joining, and removal requires a fresh invitation or approval", async () => {
  const { owner, colleague } = await verifiedWorkspace();
  const toggle = (account: TestAccount, autoJoin: boolean) =>
    request(account, verification, "PATCH", { autoJoin });
  expect((await toggle(colleague, true)).status).toBe(404);
  expect(await (await toggle(owner, true)).json()).toMatchObject({ autoJoin: true });
  expect((await verifyAddress(colleague)).status).toBe(200);
  expect(await (await request(colleague, path)).json()).toMatchObject({ role: "member" });
  expect(
    (await request(owner, path + "/members/" + colleague.accountId, "DELETE", {})).status,
  ).toBe(200);
  const browser = "b".repeat(43);
  expect(
    (
      await authorize(
        await request(colleague, "/v1/lark/login", "POST", { address: "payments", browser }),
      )
    ).status,
  ).toBe(302);
  expect((await request(colleague, path)).status).toBe(404);
  const ask = await request(colleague, "/v1/workspaces/access-requests", "POST", {
    target: { kind: "workspace", workspaceId: id },
  });
  const access = z.object({ id: z.string() }).parse(await ask.json());
  expect(
    (
      await request(owner, path + "/access-requests/" + access.id + "/approve", "POST", {
        role: "member",
      })
    ).status,
  ).toBe(200);
  expect((await request(colleague, path)).status).toBe(200);
  expect((await request(colleague, path + "/leave", "POST")).status).toBe(200);
  expect((await request(colleague, path)).status).toBe(404);
  expect(
    (
      await authorize(
        await request(colleague, "/v1/lark/login", "POST", {
          address: "payments",
          browser,
        }),
      )
    ).status,
  ).toBe(302);
  expect((await request(colleague, path)).status).toBe(200);
  expect(await (await toggle(owner, false)).json()).toMatchObject({ autoJoin: false });
});

test("Automatic joining respects the 200-person cap and leaves sign-in available", async () => {
  const { owner, colleague } = await verifiedWorkspace();
  const db = await service.d1();
  await certifyGrantChange(db, id, () =>
    db.batch([
      db
        .prepare(`WITH RECURSIVE numbers(n) AS
    (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 199)
    INSERT INTO workspace_memberships (workspace_id, account_id, role, joined_at, via)
    SELECT ?, 'guest-' || n, 'guest', ?, 'link' FROM numbers`)
        .bind(id, Date.now()),
    ]),
  );
  expect((await request(owner, verification, "PATCH", { autoJoin: true })).status).toBe(200);
  expect((await verifyAddress(colleague)).status).toBe(200);
  expect((await request(colleague, path)).status).toBe(404);
  expect(await (await request(owner, path)).json()).toMatchObject({ memberCount: 200 });
});

test("Connecting with automatic joining lets a colleague in at once and gives Members 7 days", async () => {
  await start();
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const member = await createTestAccount(db);
  const colleague = await createTestAccount(db);
  await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
  await addWorkspaceMember(db, id, member);
  const started = Date.now();
  await connect(owner, id, true);
  const review = z
    .object({ enabled: z.literal(true), autoJoin: z.literal(true), deadline: z.int() })
    .loose()
    .parse(await (await request(owner, verification)).json());
  expect(review.deadline).toBeGreaterThanOrEqual(started + 7 * 86400000);
  expect(review).toMatchObject({ members: [{ accountId: member.accountId, status: "pending" }] });
  expect((await request(member, path)).status).toBe(200);
  expect(
    (await request(owner, path + "/lark/address", "PUT", { address: "payments" })).status,
  ).toBe(200);
  const join = await prepareVerification(colleague, undefined, "payments");
  expect((await join()).status).toBe(200);
  expect(await (await request(colleague, path)).json()).toMatchObject({ role: "member" });
});
