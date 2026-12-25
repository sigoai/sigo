import assert from "node:assert/strict";
import { createHmac, randomUUID, sign } from "node:crypto";

import { type ChannelKeyCertificate } from "@sigo/relay/contract";
import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { createEnvironment, link, prove, readLinkTag, unlink } from "./environments.ts";
import { connect } from "./host-daemon.ts";
import { startService, TEST_AUTH_SECRET, type TestService } from "./service.ts";

const WEB = "https://web.test";
const PATH = "/v1/account/environments";

async function list(service: TestService, account: TestAccount) {
  const response = await service.fetch(PATH, {
    headers: { Origin: WEB, Authorization: `Bearer ${account.sessionToken}` },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("access-control-allow-origin"), WEB);
  return (await response.json()) as {
    quota: number;
    environments: {
      id: string;
      name: string;
      publicKey: string;
      linkedAt: string;
      online: boolean;
      generation?: string;
      channelKeyCertificate?: ChannelKeyCertificate;
    }[];
  };
}

// Seam 1: Host daemon registers EnvironmentLink using an Account session, and Web lists Environments by Account.
describe("账号下的环境", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("registers a channel certificate and keeps the newest valid rotation", async () => {
    const api = await startService();
    service = api;
    const owner = await createTestAccount(await api.d1());
    const computer = createEnvironment();
    const now = Date.now();
    const certificate = (notAfter: number, signer = computer) => {
      const publicKey = createEnvironment().publicKey;
      const signature = sign(
        "sha256",
        Buffer.from(
          `Sigo channel key certificate\0${computer.id}\u00002\0${publicKey}\0${notAfter}`,
        ),
        { key: signer.signingKey, dsaEncoding: "ieee-p1363" },
      ).toString("base64url");
      return { environmentId: computer.id, protocolVersion: 2, publicKey, notAfter, signature };
    };
    const first = certificate(now + 86_400_000);
    const next = certificate(now + 2 * 86_400_000);
    const register = (channelKeyCertificate: ChannelKeyCertificate) =>
      api.fetch(PATH, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${owner.sessionToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          environmentId: computer.id,
          publicKey: computer.publicKey,
          name: "Studio",
          proof: prove(computer, owner.accountId, undefined, api.origin.origin),
          origin: computer.origin,
          channelKeyCertificate,
        }),
      });
    const rotate = (certificate: ChannelKeyCertificate) =>
      api.fetch(`${PATH}/${computer.id}/channel-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(certificate),
      });

    assert.equal((await rotate(next)).status, 404);
    assert.equal((await register(first)).status, 200);
    assert.deepEqual((await list(api, owner)).environments[0]?.channelKeyCertificate, first);
    assert.equal(
      (await rotate(certificate(now + 3 * 86_400_000, createEnvironment()))).status,
      400,
    );
    assert.equal((await rotate(next)).status, 204);
    assert.equal((await rotate(first)).status, 204);
    assert.equal((await register(first)).status, 200);
    assert.deepEqual((await list(api, owner)).environments[0]?.channelKeyCertificate, next);
  });

  test("a retry for a removed link cannot delete its replacement", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1());
    const computer = createEnvironment();
    assert.equal((await link(service, owner, computer)).status, 200);
    const tag = await readLinkTag(service, owner, computer.id);
    const missingPrecondition = await service.fetch(`${PATH}/${computer.id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${owner.sessionToken}` },
    });
    assert.equal(missingPrecondition.status, 428);
    const unlink = () =>
      service!.fetch(`${PATH}/${computer.id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${owner.sessionToken}`, "If-Match": tag },
      });
    assert.equal((await unlink()).status, 204);
    assert.equal((await unlink()).status, 204);
    assert.equal((await link(service, owner, computer)).status, 200);
    assert.notEqual(await readLinkTag(service, owner, computer.id), tag);
    assert.equal((await unlink()).status, 412);
    assert.equal((await list(service, owner)).environments[0]?.id, computer.id);
  });

  test("removing a computer only while it is offline keeps one that is back online", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1());
    const computer = createEnvironment();
    assert.equal((await link(service, owner, computer)).status, 200);
    // Reconnecting does not change the generation of the list that the user looks at.
    const tag = await readLinkTag(service, owner, computer.id);
    const remove = (condition: string) =>
      service!.fetch(`${PATH}/${computer.id}${condition}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${owner.sessionToken}`, "If-Match": tag },
      });
    const socket = await connect(service, computer);
    const refused = await remove("?when=offline");
    assert.equal(refused.status, 412);
    assert.deepEqual(await refused.json(), { error: "link_changed" });
    assert.equal((await remove("?when=idle")).status, 400);

    // It stays connected, and it can connect again.
    assert.equal((await list(service, owner)).environments[0]?.online, true);
    socket.close();
    await socket.closed;
    const again = await connect(service, computer);
    again.close();
    await again.closed;

    // An interrupted removal continues whatever the connection looks like.
    await service.reconfigure({ relayCleanupUnavailable: true });
    const deadline = Date.now() + 5000;
    while ((await list(service, owner)).environments[0]?.online) assert.ok(Date.now() < deadline);
    assert.equal((await remove("?when=offline")).status, 503);
    await service.reconfigure({});
    assert.equal((await remove("?when=offline")).status, 204);
    assert.equal((await remove("?when=offline")).status, 204);
    assert.deepEqual((await list(service, owner)).environments, []);
  });

  test("a computer that is online can still be unlinked without that condition", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1());
    const computer = createEnvironment();
    assert.equal((await link(service, owner, computer)).status, 200);
    const socket = await connect(service, computer);
    assert.equal((await unlink(service, owner, computer.id)).status, 204);
    assert.equal((await socket.closed).code, 1008);
    assert.deepEqual((await list(service, owner)).environments, []);
  });

  test("rename is scoped to the Account and cannot rename a replacement link", async () => {
    service = await startService();
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const other = await createTestAccount(db);
    const computer = createEnvironment();
    assert.equal((await link(service, owner, computer)).status, 200);
    const tag = await readLinkTag(service, owner, computer.id);
    const patch = (account: TestAccount, name: string, ifMatch?: string) =>
      service!.fetch(`${PATH}/${computer.id}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${account.sessionToken}`,
          "Content-Type": "application/json",
          ...(ifMatch && { "If-Match": ifMatch }),
        },
        body: JSON.stringify({ name }),
      });

    assert.equal((await patch(owner, "Studio")).status, 428);
    assert.equal((await patch(other, "Other Account", tag)).status, 412);
    assert.equal((await patch(owner, "Invalid\nname", tag)).status, 400);
    assert.equal((await patch(owner, "Studio", tag)).status, 204);
    assert.equal((await list(service, owner)).environments[0]?.name, "Studio");
    assert.equal(
      (
        await service.fetch(`${PATH}/${computer.id}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${owner.sessionToken}`, "If-Match": tag },
        })
      ).status,
      204,
    );
    assert.equal((await link(service, owner, computer)).status, 200);
    assert.equal((await patch(owner, "Old Computer", tag)).status, 412);
    assert.equal((await list(service, owner)).environments[0]?.name, "vps-tokyo");
  });

  test("unlink requires Bearer authentication even with a valid browser session cookie", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1());
    const computer = createEnvironment();
    assert.equal((await link(service, owner, computer)).status, 200);
    const tag = await readLinkTag(service, owner, computer.id);
    const signature = createHmac("sha256", TEST_AUTH_SECRET)
      .update(owner.sessionToken)
      .digest("base64");
    const cookie = `__Secure-better-auth.session_token=${encodeURIComponent(`${owner.sessionToken}.${signature}`)}`;
    const cookieList = await service.fetch(PATH, { headers: { Cookie: cookie } });
    assert.equal(cookieList.status, 200);
    for (const credentials of [{}, { Authorization: "Bearer invalid-session" }]) {
      const response = await service.fetch(`${PATH}/${computer.id}`, {
        method: "DELETE",
        headers: { Cookie: cookie, "If-Match": tag, ...credentials },
      });
      assert.equal(response.status, 401);
    }
    assert.equal((await list(service, owner)).environments[0]?.id, computer.id);
  });

  test("the API enforces its Environment quota without touching existing links", async () => {
    service = await startService({ bindings: { SIGO_ENVIRONMENT_QUOTA: "2" } });
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const other = await createTestAccount(db);
    const first = createEnvironment();
    const second = createEnvironment();
    const foreign = createEnvironment();
    assert.equal((await link(service, owner, first)).status, 200);
    assert.equal((await link(service, owner, second)).status, 200);
    assert.equal((await link(service, other, foreign)).status, 200);
    const before = await list(service, owner);
    assert.deepEqual(
      (await list(service, other)).environments.map(({ id }) => id),
      [foreign.id],
    );
    assert.deepEqual(await link(service, owner, createEnvironment()), {
      status: 403,
      body: { error: "quota_reached", quota: 2 },
    });
    assert.equal((await link(service, owner, first)).status, 200);
    assert.deepEqual(await list(service, owner), before);
  });

  test("unlink is scoped to the session account and frees a slot", async () => {
    service = await startService({ bindings: { SIGO_ENVIRONMENT_QUOTA: "1" } });
    const db = await service.d1();
    const owner = await createTestAccount(db);
    const other = await createTestAccount(db);
    const computer = createEnvironment();
    const foreign = createEnvironment();
    assert.equal((await link(service, owner, computer)).status, 200);
    assert.equal((await link(service, other, foreign)).status, 200);
    const tag = await readLinkTag(service, owner, computer.id);
    const unlink = (id: string, account?: TestAccount) =>
      service!.fetch(`${PATH}/${id}`, {
        method: "DELETE",
        headers: {
          "If-Match": tag,
          ...(account && { Authorization: `Bearer ${account.sessionToken}` }),
        },
      });

    assert.equal((await unlink(computer.id)).status, 401);
    assert.equal((await unlink(foreign.id, owner)).status, 204);
    assert.equal((await list(service, other)).environments[0]?.id, foreign.id);
    assert.equal((await unlink(computer.id, owner)).status, 204);
    assert.equal((await unlink(computer.id, owner)).status, 204);
    assert.deepEqual((await list(service, owner)).environments, []);
    const status = await service.fetch("/v1/environment-link", {
      method: "POST",
      body: JSON.stringify({ accountId: owner.accountId, environmentId: computer.id }),
    });
    assert.deepEqual(await status.json(), { linked: false });
    assert.equal((await link(service, owner, createEnvironment())).status, 200);
  });

  test("登记后环境归属当前账号，只出现在该账号的「我的电脑」里", async () => {
    service = await startService();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1);
    const other = await createTestAccount(d1);
    const environment = createEnvironment();

    const linked = await link(service, owner, environment);
    assert.deepEqual(linked, { status: 200, body: { environmentId: environment.id } });
    const listed = await list(service, owner);
    assert.equal(listed.quota, 3);
    // Environment public key is returned with the list; devices use it to verify the end-to-end handshake when opening an Environment.
    assert.deepEqual(
      listed.environments.map(({ id, name, publicKey }) => ({ id, name, publicKey })),
      [{ id: environment.id, name: "vps-tokyo", publicKey: environment.publicKey }],
    );
    assert.ok(Math.abs(Date.parse(listed.environments[0]?.linkedAt ?? "") - Date.now()) < 60_000);
    assert.deepEqual((await list(service, other)).environments, []);
  });

  test("同一环境重新登录保持幂等并更新名字；其他账号不能抢占", async () => {
    service = await startService();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1);
    const other = await createTestAccount(d1);
    const environment = createEnvironment();
    await link(service, owner, environment);

    assert.equal((await link(service, owner, environment, "vps-osaka")).status, 200);
    assert.deepEqual(
      (await list(service, owner)).environments.map(({ name }) => name),
      ["vps-osaka"],
    );
    assert.deepEqual(await link(service, other, environment), {
      status: 409,
      body: { error: "environment_taken", reason: "other_account" },
    });
    assert.deepEqual((await list(service, other)).environments, []);
  });

  test("the list carries each link generation so the account can remove an offline computer", async () => {
    service = await startService({ bindings: { SIGO_ENVIRONMENT_QUOTA: "1" } });
    const owner = await createTestAccount(await service.d1());
    const computer = createEnvironment();
    assert.equal((await link(service, owner, computer)).status, 200);
    const [listed] = (await list(service, owner)).environments;
    assert.ok(listed?.generation);
    // The listed generation is the same strong ETag the computer itself reads from link status.
    assert.equal(`"${listed.generation}"`, await readLinkTag(service, owner, computer.id));
    const remove = await service.fetch(`${PATH}/${computer.id}`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${owner.sessionToken}`,
        "If-Match": `"${listed.generation}"`,
      },
    });
    assert.equal(remove.status, 204);
    assert.deepEqual((await list(service, owner)).environments, []);
    // The old link no longer admits the computer; signing in on it again links a new generation.
    const status = await service.fetch("/v1/environment-link", {
      method: "POST",
      body: JSON.stringify({ accountId: owner.accountId, environmentId: computer.id }),
    });
    assert.deepEqual(await status.json(), { linked: false });
    assert.equal((await link(service, owner, computer)).status, 200);
    const [relinked] = (await list(service, owner)).environments;
    assert.equal(relinked?.id, computer.id);
    assert.notEqual(relinked?.generation, listed.generation);
  });

  test("environment_taken tells another account apart from a key change on the same account", async () => {
    service = await startService();
    const d1 = await service.d1();
    const owner = await createTestAccount(d1);
    const other = await createTestAccount(d1);
    const environment = createEnvironment();
    assert.equal((await link(service, owner, environment)).status, 200);
    // Same Environment ID, rebuilt identity key: the old record still holds the ID on this account.
    const rebuilt = { ...createEnvironment(), id: environment.id };
    assert.deepEqual(await link(service, owner, rebuilt), {
      status: 409,
      body: { error: "environment_taken", reason: "key_changed" },
    });
    assert.deepEqual(await link(service, other, rebuilt), {
      status: 409,
      body: { error: "environment_taken", reason: "other_account" },
    });
  });

  test("超出电脑配额时拒绝新环境并给出配额；已挂的环境仍可重新登录", async () => {
    service = await startService({ bindings: { SIGO_ENVIRONMENT_QUOTA: "2" } });
    const account = await createTestAccount(await service.d1());
    const first = createEnvironment();
    await link(service, account, first);
    await link(service, account, createEnvironment());

    assert.deepEqual(await link(service, account, createEnvironment()), {
      status: 403,
      body: { error: "quota_reached", quota: 2 },
    });
    assert.equal((await link(service, account, first)).status, 200);
    assert.equal((await list(service, account)).environments.length, 2);
  });

  test("没有会话、会话过期或持钥证明不符时拒绝登记", async () => {
    service = await startService();
    const d1 = await service.d1();
    const account = await createTestAccount(d1);
    const expired = await createTestAccount(d1, { expiresInMs: -1000 });
    const environment = createEnvironment();

    const anonymous = await service.fetch(PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(anonymous.status, 401);
    assert.equal((await link(service, expired, environment)).status, 401);

    // Proofs issued for another account, another environment, or signed by another key must all be rejected.
    const stranger = createEnvironment();
    for (const proof of [
      prove(environment, expired.accountId),
      prove(environment, account.accountId, randomUUID()),
      prove(stranger, account.accountId, environment.id),
    ])
      assert.deepEqual(await link(service, account, environment, "x", proof), {
        status: 400,
        body: { error: "invalid_proof" },
      });
    assert.deepEqual(await link(service, account, environment, ""), {
      status: 400,
      body: { error: "invalid_request" },
    });
    assert.deepEqual((await list(service, account)).environments, []);
  });

  test("「我的电脑」按 cf-connecting-ip 限流：同一 IP 一分钟内超过 120 次被拒（429），其他 IP 不受影响", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1());
    const attempt = (ip: string) =>
      service!.fetch(PATH, {
        ip,
        headers: { Origin: WEB, Authorization: `Bearer ${owner.sessionToken}` },
      });
    const statuses = new Set<number>();
    for (let index = 0; index < 120; index++) statuses.add((await attempt("203.0.113.7")).status);
    assert.deepEqual([...statuses], [200]);
    const limited = await attempt("203.0.113.7");
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("access-control-allow-origin"), WEB);
    assert.deepEqual(await limited.json(), { error: "rate_limited" });
    assert.equal((await attempt("203.0.113.8")).status, 200);
  });

  test("只给 Web origin 开 CORS 预检", async () => {
    service = await startService();
    const preflight = (origin: string) =>
      service!.fetch(PATH, {
        method: "OPTIONS",
        headers: { Origin: origin, "Access-Control-Request-Method": "GET" },
      });
    const allowed = await preflight(WEB);
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get("access-control-allow-origin"), WEB);
    assert.match(allowed.headers.get("access-control-allow-headers") ?? "", /Authorization/);
    assert.equal((await preflight("https://evil.test")).status, 403);
  });
});
