import { afterEach, expect, test } from "vitest";
import { z } from "zod";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { fakeLark } from "./fake-lark.ts";
import { startService, type TestService } from "./service.ts";
import { addWorkspaceMember, seedWorkspaces } from "./workspaces.ts";

let service: TestService;
const id = crypto.randomUUID();
const other = crypto.randomUUID();
const first = "/v1/workspaces/" + id + "/lark";
const second = "/v1/workspaces/" + other + "/lark";
const lark = fakeLark();
afterEach(async () => service?.dispose());

async function setup() {
  service = await startService({
    outbound: lark.outbound,
    origin: "https://sigo.example.test",
    bindings: { SIGO_LARK_ENABLED: "true" },
  });
  const db = await service.d1();
  const owner = await createTestAccount(db);
  const another = await createTestAccount(db);
  await seedWorkspaces(db, owner, [{ id, name: "Payments", key: "PAY" }]);
  await seedWorkspaces(db, another, [{ id: other, name: "Books", key: "PAY" }]);
  return { owner, another };
}

function request(endpoint: string, account?: TestAccount, method = "GET", body?: unknown) {
  return service.fetch(endpoint, {
    method,
    headers: {
      origin: service.webOrigin,
      ...(account && { authorization: "Bearer " + account.sessionToken }),
      "content-type": "application/json",
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

function claim(endpoint: string, account: TestAccount, address: string) {
  return request(endpoint + "/address", account, "PUT", { address });
}

test("Only the Owner can claim a valid address, and a former one stays reserved", async () => {
  const { owner, another } = await setup();
  const member = await createTestAccount(await service.d1());
  await addWorkspaceMember(await service.d1(), id, member);
  expect((await claim(first, member, "acme")).status).toBe(404);
  for (const invalid of [
    "a",
    "a".repeat(64),
    "-acme",
    "acme-",
    "a--b",
    "a/b",
    "a.b",
    "login",
    "ADMIN",
  ]) {
    expect((await claim(first, owner, invalid)).status).toBe(400);
  }
  expect((await claim(first, owner, "Acme")).status).toBe(200);
  expect((await claim(first, owner, "acme-pay")).status).toBe(200);
  expect((await claim(second, another, "acme")).status).toBe(409);
  expect(await (await request(first, owner)).json()).toMatchObject({ address: "acme-pay" });
  expect((await claim(first, owner, "acme")).status).toBe(200);
  expect(await (await request(first, owner)).json()).toMatchObject({ address: "acme" });
});

function lookup(address: string, browser?: string) {
  return request("/v1/lark/login", undefined, "POST", { address, browser });
}

test("A simultaneous claim has one winner and the loser cannot take the former address", async () => {
  const { owner, another } = await setup();
  const results = await Promise.all([claim(first, owner, "acme"), claim(second, another, "ACME")]);
  expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([200, 409]);
  const won = results[0]?.status === 200;
  expect((await claim(won ? first : second, won ? owner : another, "new-name")).status).toBe(200);
  expect((await claim(won ? second : first, won ? another : owner, "acme")).status).toBe(409);
});

async function connect(endpoint: string, owner: TestAccount, company = "Acme") {
  const setupResponse = await request(endpoint, owner, "POST", {
    appId: "cli_example",
    secret: "test-application-key",
  });
  const { attempt, launch } = z
    .object({ launch: z.url(), attempt: z.uuid() })
    .parse(await setupResponse.json());
  const redirect = await service.fetch(launch);
  const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
  const callback = lark.authorize(z.url().parse(redirect.headers.get("location")));
  expect((await service.fetch(callback, { headers: { cookie } })).status).toBe(200);
  expect((await request(endpoint, owner, "PUT", { attempt, company })).status).toBe(200);
}

test("Connecting names the sign-in link after the Workspace, then after the company", async () => {
  const { owner, another } = await setup();
  const third = crypto.randomUUID();
  const fourth = crypto.randomUUID();
  const db = await service.d1();
  await seedWorkspaces(db, another, [
    { id: third, name: "Payments", key: "PAB" },
    { id: fourth, name: "\u652f\u4ed8", key: "PAC" },
  ]);
  const endpoint = (workspace: string) => "/v1/workspaces/" + workspace + "/lark";
  await connect(first, owner);
  expect(await (await request(first, owner)).json()).toMatchObject({ address: "payments" });
  // One person in Lark belongs to one Account.
  lark.setUser("ou_second_owner");
  await connect(endpoint(third), another);
  expect(await (await request(endpoint(third), another)).json()).toMatchObject({ address: "acme" });
  await connect(endpoint(fourth), another);
  expect(await (await request(endpoint(fourth), another)).json()).not.toHaveProperty("address");
});

test("Connecting keeps the address the Owner chose", async () => {
  const { owner } = await setup();
  expect((await claim(first, owner, "pay")).status).toBe(200);
  await connect(first, owner);
  expect(await (await request(first, owner)).json()).toMatchObject({ address: "pay" });
});

test("A sign-in link tells a signed-in person their Workspace, and nobody else its id", async () => {
  const { owner, another } = await setup();
  await connect(first, owner);
  const find = async (account?: TestAccount) =>
    (await request("/v1/lark/login", account, "POST", { address: "payments" })).json();
  expect(await find()).toEqual({ available: true, name: "Payments" });
  expect(await find(owner)).toEqual({
    available: true,
    name: "Payments",
    workspace: { id, member: true },
  });
  expect(await find(another)).toEqual({
    available: true,
    name: "Payments",
    workspace: { id, member: false },
  });
});

test("A signed-in person links Lark to the Account they have open", async () => {
  const { owner, another } = await setup();
  await connect(first, owner);
  lark.setUser("ou_another");
  const browser = "b".repeat(43);
  const { launch } = z
    .object({ launch: z.url() })
    .parse(
      await (
        await request("/v1/lark/login", another, "POST", { address: "payments", browser })
      ).json(),
    );
  const redirect = await service.fetch(launch);
  const cookie = z.string().parse(redirect.headers.get("set-cookie")?.split(";")[0]);
  const callback = lark.authorize(z.url().parse(redirect.headers.get("location")));
  const back = await service.fetch(callback, { headers: { cookie } });
  const result = new URLSearchParams(
    new URL(z.url().parse(back.headers.get("location"))).hash.slice(1),
  );
  expect(result.get("lark")).toBe("choice");
  const decide = (action: string, account: TestAccount) =>
    request("/v1/lark/decision", account, "POST", {
      pending: result.get("pending"),
      browser,
      action,
    });
  expect((await decide("link", owner)).status).toBe(409);
  expect((await decide("create", another)).status).toBe(409);
  expect(await (await decide("link", another)).json()).toEqual({ linked: true, workspace: id });
});

test("Only live connected Workspaces resolve, including former addresses", async () => {
  const { owner, another } = await setup();
  expect((await claim(first, owner, "acme")).status).toBe(200);
  expect((await claim(second, another, "books")).status).toBe(200);
  await connect(first, owner);
  expect((await claim(first, owner, "acme-pay")).status).toBe(200);
  for (const address of ["acme", "ACME-pay"]) {
    expect(await (await lookup(address)).json()).toEqual({ available: true, name: "Payments" });
    expect((await lookup(address, "a".repeat(43))).status).toBe(200);
  }
  expect((await request("/v1/workspaces/" + id, owner, "DELETE", { version: 1 })).status).toBe(200);
  for (const address of ["absent", "books", "acme", "acme-pay"]) {
    expect(await (await lookup(address)).json()).toEqual({ available: false });
    expect((await lookup(address, "a".repeat(43))).status).toBe(404);
  }
  expect((await claim(second, another, "acme")).status).toBe(409);
});

test("Address discovery is rate limited", async () => {
  await setup();
  for (let index = 0; index < 30; index++) {
    expect((await lookup("missing")).status).toBe(200);
  }
  expect((await lookup("missing")).status).toBe(429);
});

test("A whole company behind one address can come back from Lark within a minute", async () => {
  await setup();
  const open = () => service.fetch("/v1/lark/authorize?launch=missing");
  const answers: number[] = [];
  for (let index = 0; index < 10; index++) {
    const batch = await Promise.all(Array.from({ length: 30 }, open));
    answers.push(...batch.map((answer) => answer.status));
  }
  expect(new Set(answers)).toEqual(new Set([400]));
  expect((await open()).status).toBe(429);
});
