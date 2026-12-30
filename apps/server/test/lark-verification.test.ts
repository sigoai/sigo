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

test("Only the Owner can review the affected Members and enable a confirmed app", async () => {
  service = await startService({
    outbound: lark.outbound,
    origin: "https://sigo.example.test",
    bindings: { SIGO_LARK_ENABLED: "true" },
  });
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const member = await createTestAccount(db);
  const guest = await createTestAccount(db);
  await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
  await addWorkspaceMember(db, id, member);
  await addWorkspaceMember(db, id, guest, { role: "guest" });
  expect((await request(owner, verification, "PUT", { pending: [] })).status).toBe(409);
  const setup = await request(owner, path + "/lark", "POST", {
    appId: "cli_example",
    secret: "test-application-key",
  });
  const attempt = z.object({ attempt: z.uuid() }).parse(await setup.clone().json()).attempt;
  expect((await authorize(setup)).status).toBe(200);
  expect((await request(owner, path + "/lark", "PUT", { attempt, company: "Acme" })).status).toBe(
    200,
  );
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
  const worker = await service.miniflare.getWorker();
  const sweep = (time: number) =>
    worker.scheduled({ cron: "*/5 * * * *", scheduledTime: new Date(time) });
  await sweep(deadline - 1);
  expect((await request(member, path)).status).toBe(200);
  await sweep(deadline);
  await sweep(deadline + 300000);
  expect((await request(member, path)).status).toBe(404);
  expect((await request(guest, path)).status).toBe(200);
  expect(await (await request(owner, "/v1/workspaces/inbox")).json()).toMatchObject({
    notifications: [{ kind: "member_paused", actorName: member.name }],
  });
  expect((await request(owner, path)).status).toBe(200);
  expect(await (await request(member, "/v1/lark/access")).json()).toMatchObject({
    workspaces: [{ id, deadline, company: "Acme", status: "paused" }],
  });
  const browser = "a".repeat(43);
  lark.setUser("ou_member");
  const login = await request(member, "/v1/lark/login", "POST", { workspaceId: id, browser });
  expect(login.status).toBe(200);
  const callback = await authorize(login);
  const pending = new URLSearchParams(
    new URL(z.url().parse(callback.headers.get("location"))).hash.slice(1),
  ).get("pending");
  expect(
    (await request(member, "/v1/lark/decision", "POST", { pending, browser, action: "link" }))
      .status,
  ).toBe(200);
  expect(await (await request(owner, verification)).json()).toMatchObject({
    members: [{ status: "verified" }],
  });
  expect((await request(member, path)).status).toBe(200);
  expect(await (await request(member, "/v1/lark/access")).json()).toEqual({ workspaces: [] });
});
