import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { startService, type ServiceOptions, type TestService } from "./service.ts";
import { addSpaceMember, seedSpaces } from "./spaces.ts";

// Space API (ADR-0045, ADR-0044) through the built API Worker on miniflare D1 with committed migrations.
// Members join through the shared Space test factory; rows the API cannot create (deleted Spaces, former keys) are
// seeded directly in D1.

const WEB = "https://web.test";

function headers(token: string | undefined): Record<string, string> {
  return {
    Origin: WEB,
    "Content-Type": "application/json",
    ...(token && { Authorization: `Bearer ${token}` }),
  };
}

function createSpace(
  service: TestService,
  account: TestAccount | undefined,
  body: unknown,
  ip?: string,
) {
  return service.fetch("/v1/spaces", {
    method: "POST",
    headers: headers(account?.sessionToken),
    body: JSON.stringify(body),
    ...(ip && { ip }),
  });
}

async function json(response: Response): Promise<Record<string, unknown>> {
  const value: unknown = await response.json();
  assert.ok(value && typeof value === "object" && !Array.isArray(value));
  return { ...value };
}

async function list(service: TestService, account: TestAccount): Promise<unknown[]> {
  const response = await service.fetch("/v1/spaces", { headers: headers(account.sessionToken) });
  assert.equal(response.status, 200);
  const value: unknown = await response.json();
  assert.ok(Array.isArray(value));
  return value;
}

async function errorCode(response: Response): Promise<unknown> {
  return (await json(response)).code;
}

describe("Space API: create, list, get", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function start(options: ServiceOptions = {}) {
    service = await startService(options);
    return service;
  }

  test("create makes the creator the only Owner and returns the Space view", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1(), { name: "Owner" });
    const before = Date.now();
    const response = await createSpace(svc, owner, {
      name: "  Payments  ",
      key: "PAY",
      color: "tile-2",
    });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), WEB);
    const space = await json(response);
    assert.match(
      String(space.id),
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    assert.deepEqual(
      { ...space, id: undefined, createdAt: undefined, updatedAt: undefined },
      {
        id: undefined,
        name: "Payments",
        key: "PAY",
        color: "tile-2",
        version: 1,
        role: "owner",
        memberCount: 1,
        membersCanInvite: true,
        canInvite: true,
        createdAt: undefined,
        updatedAt: undefined,
      },
    );
    assert.ok(Number(space.createdAt) >= before && space.createdAt === space.updatedAt);

    const got = await svc.fetch(`/v1/spaces/${String(space.id)}`, {
      headers: headers(owner.sessionToken),
    });
    assert.equal(got.status, 200);
    assert.deepEqual(await json(got), space);
    assert.deepEqual(await list(svc, owner), [space]);
  });

  test("a key is unique per Owner but two Owners may share it", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const first = await createTestAccount(d1, { email: "first@example.com" });
    const second = await createTestAccount(d1, { email: "second@example.com" });
    const input = { name: "Payments", key: "PAY", color: "tile-1" };
    assert.equal((await createSpace(svc, first, input)).status, 201);

    const taken = await createSpace(svc, first, { ...input, name: "Other" });
    assert.equal(taken.status, 409);
    assert.equal(await errorCode(taken), "SPACE_KEY_TAKEN");
    assert.equal((await createSpace(svc, second, input)).status, 201);
    assert.equal((await list(svc, first)).length, 1);
  });

  test("deleted Spaces and former keys keep the key reserved", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const created = await json(
      await createSpace(svc, owner, { name: "Old", key: "OLD", color: "tile-1" }),
    );
    await d1
      .prepare("UPDATE spaces SET deleted_at = ? WHERE id = ?")
      .bind(Date.now(), created.id)
      .run();
    await d1
      .prepare(
        "INSERT INTO space_key_aliases (space_id, owner_account_id, key, retired_at) VALUES (?, ?, 'FMR', ?)",
      )
      .bind(created.id, owner.accountId, Date.now())
      .run();

    for (const key of ["OLD", "FMR"]) {
      const response = await createSpace(svc, owner, { name: "New", key, color: "tile-1" });
      assert.equal(await errorCode(response), "SPACE_KEY_TAKEN", key);
    }
  });

  test("invalid names, keys, and colors are rejected", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const valid = { name: "Payments", key: "PAY", color: "tile-1" };
    const invalid = [
      { ...valid, name: "   " },
      { ...valid, name: "x".repeat(65) },
      { ...valid, key: "P" },
      { ...valid, key: "PAYMEN" },
      { ...valid, key: "pay" },
      { ...valid, key: "PA1" },
      { ...valid, color: "tile-5" },
      { ...valid, color: "#ff0000" },
    ];
    for (const body of invalid) {
      const response = await createSpace(svc, owner, body);
      assert.equal(response.status, 400, JSON.stringify(body));
    }
    const longest = await createSpace(svc, owner, { ...valid, name: ` ${"x".repeat(64)} ` });
    assert.equal(longest.status, 201);
    assert.deepEqual(await list(svc, owner).then((spaces) => spaces.length), 1);
  });

  test("list and get show only live Spaces the Account belongs to", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const member = await createTestAccount(d1, { email: "member@example.com" });
    const stranger = await createTestAccount(d1, { email: "stranger@example.com" });
    const shared = await json(
      await createSpace(svc, owner, { name: "Shared", key: "SHR", color: "tile-1" }),
    );
    const gone = await json(
      await createSpace(svc, owner, { name: "Gone", key: "GON", color: "tile-2" }),
    );
    await addSpaceMember(d1, shared.id, member);
    await d1
      .prepare("UPDATE spaces SET deleted_at = ? WHERE id = ?")
      .bind(Date.now(), gone.id)
      .run();

    const memberView = await list(svc, member);
    assert.equal(memberView.length, 1);
    assert.deepEqual(memberView[0], { ...shared, role: "member", memberCount: 2 });
    assert.deepEqual(
      (await list(svc, owner)).map((space) => (space as Record<string, unknown>).key),
      ["SHR"],
    );
    assert.deepEqual(await list(svc, stranger), []);

    for (const [account, id] of [
      [stranger, shared.id],
      [owner, gone.id],
      [owner, "01930000-0000-7000-8000-000000000000"],
    ] as const) {
      const response = await svc.fetch(`/v1/spaces/${String(id)}`, {
        headers: headers(account.sessionToken),
      });
      assert.equal(response.status, 404);
      assert.equal(await errorCode(response), "NOT_FOUND");
    }
  });

  test("an Owner may have at most 100 live Spaces", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const now = Date.now();
    const statements = Array.from({ length: 100 }, (_, index) =>
      d1
        .prepare(
          "INSERT INTO spaces (id, owner_account_id, name, key, color, version, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, 'tile-1', 1, ?, ?, ?)",
        )
        .bind(
          `seed-${index}`,
          owner.accountId,
          `Seed ${index}`,
          `S${String.fromCodePoint(65 + Math.floor(index / 26))}${String.fromCodePoint(65 + (index % 26))}`,
          now,
          now,
          // One deleted Space does not count toward the limit.
          index === 0 ? now : null,
        ),
    );
    await d1.batch(statements);

    assert.equal(
      (await createSpace(svc, owner, { name: "Ninety-nine", key: "LAST", color: "tile-1" })).status,
      201,
    );
    const over = await createSpace(svc, owner, { name: "Over", key: "OVER", color: "tile-1" });
    assert.equal(over.status, 409);
    assert.equal(await errorCode(over), "SPACE_LIMIT_REACHED");
  });

  test("a denying entitlement refuses writes with ENTITLEMENT_REQUIRED", async () => {
    const svc = await start({ spaceEntitlement: "deny" });
    const owner = await createTestAccount(await svc.d1());
    const response = await createSpace(svc, owner, { name: "Pay", key: "PAY", color: "tile-1" });
    assert.equal(response.status, 402);
    assert.equal(await errorCode(response), "ENTITLEMENT_REQUIRED");
    assert.deepEqual(await list(svc, owner), []);
  });

  test("no binding can switch the production Worker to a denying entitlement", async () => {
    const svc = await start({ bindings: { SIGO_SPACE_ENTITLEMENT: "deny" } });
    const owner = await createTestAccount(await svc.d1());
    const response = await createSpace(svc, owner, { name: "Pay", key: "PAY", color: "tile-1" });
    assert.equal(response.status, 201);
  });

  test("calls without a session are unauthorized and preflight allows the Web origin", async () => {
    const svc = await start();
    const anonymous = await svc.fetch("/v1/spaces", { headers: headers(undefined) });
    assert.equal(anonymous.status, 401);
    assert.equal(await errorCode(anonymous), "UNAUTHORIZED");
    const created = await createSpace(svc, undefined, { name: "P", key: "PA", color: "tile-1" });
    assert.equal(created.status, 401);

    const preflight = await svc.fetch("/v1/spaces", {
      method: "OPTIONS",
      headers: { Origin: WEB, "Access-Control-Request-Method": "POST" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), WEB);
    const unknown = await svc.fetch("/v1/spaces/a/b/c", { headers: headers(undefined) });
    assert.equal(unknown.status, 404);
  });
});

describe("Space API: OpenAPI document", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("a signed-in Account reads an OpenAPI document that lists every Space route", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1());
    const anonymous = await service.fetch("/v1/spaces/openapi.json", {
      headers: headers(undefined),
    });
    assert.equal(anonymous.status, 401);

    const response = await service.fetch("/v1/spaces/openapi.json", {
      headers: headers(owner.sessionToken),
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), WEB);
    const document = await json(response);
    assert.match(String(document.openapi), /^3\.1\./);
    assert.deepEqual(document.servers, [{ url: "/v1" }]);
    const paths = document.paths;
    assert.ok(paths && typeof paths === "object");
    const routes = Object.entries(paths)
      .flatMap(([path, operations]: [string, object]) =>
        Object.keys(operations).map((method) => `${method.toUpperCase()} ${path}`),
      )
      .toSorted();
    assert.deepEqual(routes, [
      "DELETE /spaces/{id}",
      "DELETE /spaces/{id}/members/{accountId}",
      "GET /spaces",
      "GET /spaces/collaborators",
      "GET /spaces/deleted",
      "GET /spaces/inbox",
      "GET /spaces/{id}",
      "GET /spaces/{id}/access-requests",
      "GET /spaces/{id}/invitations",
      "GET /spaces/{id}/invite-link",
      "GET /spaces/{id}/members",
      "GET /spaces/{id}/members/events",
      "GET /spaces/{id}/members/{accountId}/impact",
      "GET /spaces/{id}/transfer",
      "POST /spaces",
      "POST /spaces/access-requests",
      "POST /spaces/access-requests/status",
      "POST /spaces/access-requests/{requestId}/withdraw",
      "POST /spaces/inbox/notifications/{notificationId}/read",
      "POST /spaces/invitations/accept",
      "POST /spaces/invitations/decline",
      "POST /spaces/invitations/preview",
      "POST /spaces/invite-link/join",
      "POST /spaces/invite-link/preview",
      "POST /spaces/{id}/access-requests/{requestId}/approve",
      "POST /spaces/{id}/access-requests/{requestId}/decline",
      "POST /spaces/{id}/invitations",
      "POST /spaces/{id}/invitations/check",
      "POST /spaces/{id}/invitations/{invitationId}/resend",
      "POST /spaces/{id}/invitations/{invitationId}/revoke",
      "POST /spaces/{id}/invite-link/reset",
      "POST /spaces/{id}/leave",
      "POST /spaces/{id}/restore",
      "POST /spaces/{id}/transfer",
      "POST /spaces/{id}/transfer/accept",
      "POST /spaces/{id}/transfer/cancel",
      "POST /spaces/{id}/transfer/decline",
      "PUT /spaces/{id}",
      "PUT /spaces/{id}/invite-link",
      "PUT /spaces/{id}/members/{accountId}/role",
    ]);
  });
});

describe("Space API: update", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function start(options: ServiceOptions = {}) {
    service = await startService(options);
    return service;
  }

  function update(svc: TestService, account: TestAccount, id: unknown, body: unknown) {
    return svc.fetch(`/v1/spaces/${String(id)}`, {
      method: "PUT",
      headers: headers(account.sessionToken),
      body: JSON.stringify(body),
    });
  }

  async function get(svc: TestService, account: TestAccount, id: unknown) {
    return json(
      await svc.fetch(`/v1/spaces/${String(id)}`, { headers: headers(account.sessionToken) }),
    );
  }

  test("the Owner changes name, key, and color with the expected version", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const created = await json(
      await createSpace(svc, owner, { name: "Payments", key: "PAY", color: "tile-1" }),
    );

    const response = await update(svc, owner, created.id, {
      name: "  Billing  ",
      key: "BIL",
      color: "tile-3",
      version: 1,
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), WEB);
    const updated = await json(response);
    assert.deepEqual(
      { ...updated, updatedAt: undefined },
      {
        ...created,
        name: "Billing",
        key: "BIL",
        color: "tile-3",
        version: 2,
        updatedAt: undefined,
      },
    );
    assert.ok(Number(updated.updatedAt) >= Number(created.updatedAt));
    assert.deepEqual(await get(svc, owner, created.id), updated);
  });

  test("an update sends only the fields it changes and keeps the rest and the key's aliases", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const created = await json(
      await createSpace(svc, owner, { name: "Payments", key: "PAY", color: "tile-1" }),
    );

    const recolored = await update(svc, owner, created.id, { color: "tile-4", version: 1 });
    assert.equal(recolored.status, 200);
    assert.deepEqual(
      { ...(await json(recolored)), updatedAt: undefined },
      { ...created, color: "tile-4", version: 2, updatedAt: undefined },
    );
    const renamed = await json(
      await update(svc, owner, created.id, { name: "Billing", version: 2 }),
    );
    assert.deepEqual([renamed.name, renamed.key, renamed.color], ["Billing", "PAY", "tile-4"]);
    const aliases = await d1
      .prepare("SELECT key FROM space_key_aliases WHERE space_id = ?")
      .bind(created.id)
      .all();
    assert.deepEqual(aliases.results, []);

    const empty = await update(svc, owner, created.id, { version: 3 });
    assert.equal(empty.status, 400);
    assert.equal((await get(svc, owner, created.id)).version, 3);
  });

  test("Members get OWNER_ONLY; non-members and deleted Spaces get NOT_FOUND", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const member = await createTestAccount(d1, { email: "member@example.com" });
    const stranger = await createTestAccount(d1, { email: "stranger@example.com" });
    const space = await json(
      await createSpace(svc, owner, { name: "Payments", key: "PAY", color: "tile-1" }),
    );
    const gone = await json(
      await createSpace(svc, owner, { name: "Gone", key: "GON", color: "tile-1" }),
    );
    await addSpaceMember(d1, space.id, member);
    await d1
      .prepare("UPDATE spaces SET deleted_at = ? WHERE id = ?")
      .bind(Date.now(), gone.id)
      .run();
    const body = { name: "Hijacked", key: "PAY", color: "tile-2", version: 1 };

    const asMember = await update(svc, member, space.id, body);
    assert.equal(asMember.status, 403);
    assert.equal(await errorCode(asMember), "OWNER_ONLY");
    for (const [account, id] of [
      [stranger, space.id],
      [owner, gone.id],
      [owner, "01930000-0000-7000-8000-000000000000"],
    ] as const) {
      const response = await update(svc, account, id, body);
      assert.equal(response.status, 404);
      assert.equal(await errorCode(response), "NOT_FOUND");
    }
    assert.equal((await get(svc, owner, space.id)).name, "Payments");
  });
  test("a stale version gets VERSION_CONFLICT with the latest Space and changes nothing", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const created = await json(
      await createSpace(svc, owner, { name: "Payments", key: "PAY", color: "tile-1" }),
    );
    const first = await json(
      await update(svc, owner, created.id, {
        name: "Billing",
        key: "PAY",
        color: "tile-1",
        version: 1,
      }),
    );
    assert.equal(first.version, 2);

    const stale = await update(svc, owner, created.id, {
      name: "Overwrite",
      key: "OVR",
      color: "tile-4",
      version: 1,
    });
    assert.equal(stale.status, 409);
    const body = await json(stale);
    assert.equal(body.code, "VERSION_CONFLICT");
    assert.deepEqual(body.data, first);
    assert.deepEqual(await get(svc, owner, created.id), first);
    // The stale write retired no key: OVR is still free and PAY is still current.
    const fresh = await createSpace(svc, owner, { name: "Other", key: "OVR", color: "tile-1" });
    assert.equal(fresh.status, 201);
  });

  test("a changed key stays reserved as an alias until the Space takes it back", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const other = await createTestAccount(d1, { email: "other@example.com" });
    const space = await json(
      await createSpace(svc, owner, { name: "Payments", key: "PAY", color: "tile-1" }),
    );
    const renamed = await json(
      await update(svc, owner, space.id, {
        name: "Payments",
        key: "PMT",
        color: "tile-1",
        version: 1,
      }),
    );
    assert.equal(renamed.key, "PMT");

    const reuse = await createSpace(svc, owner, { name: "New", key: "PAY", color: "tile-1" });
    assert.equal(reuse.status, 409);
    assert.equal(await errorCode(reuse), "SPACE_KEY_TAKEN");
    // Another Owner's key space is separate.
    assert.equal(
      (await createSpace(svc, other, { name: "Theirs", key: "PAY", color: "tile-1" })).status,
      201,
    );

    const back = await update(svc, owner, space.id, {
      name: "Payments",
      key: "PAY",
      color: "tile-1",
      version: 2,
    });
    assert.equal(back.status, 200);
    assert.equal((await json(back)).key, "PAY");
    const aliases = await d1
      .prepare("SELECT key FROM space_key_aliases WHERE space_id = ? ORDER BY key")
      .bind(space.id)
      .all<{ key: string }>();
    assert.deepEqual(
      aliases.results.map(({ key }) => key),
      ["PMT"],
    );
  });

  test("a key used by another of the Owner's Spaces, deleted Spaces, or their former keys is taken", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const space = await json(
      await createSpace(svc, owner, { name: "Payments", key: "PAY", color: "tile-1" }),
    );
    const live = await json(
      await createSpace(svc, owner, { name: "Platform", key: "PLT", color: "tile-2" }),
    );
    const gone = await json(
      await createSpace(svc, owner, { name: "Gone", key: "GON", color: "tile-3" }),
    );
    await d1
      .prepare("UPDATE spaces SET deleted_at = ? WHERE id = ?")
      .bind(Date.now(), gone.id)
      .run();
    await d1
      .prepare(
        "INSERT INTO space_key_aliases (space_id, owner_account_id, key, retired_at) VALUES (?, ?, 'FMR', ?)",
      )
      .bind(live.id, owner.accountId, Date.now())
      .run();

    for (const key of ["PLT", "GON", "FMR"]) {
      const response = await update(svc, owner, space.id, {
        name: "Payments",
        key,
        color: "tile-1",
        version: 1,
      });
      assert.equal(response.status, 409, key);
      assert.equal(await errorCode(response), "SPACE_KEY_TAKEN", key);
    }
    const unchanged = await get(svc, owner, space.id);
    assert.equal(unchanged.key, "PAY");
    assert.equal(unchanged.version, 1);
  });

  test("invalid input is rejected and a denying entitlement refuses with ENTITLEMENT_REQUIRED", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const space = await json(
      await createSpace(svc, owner, { name: "Payments", key: "PAY", color: "tile-1" }),
    );
    const valid = { name: "Payments", key: "PAY", color: "tile-1", version: 1 };
    for (const body of [
      { ...valid, name: " " },
      { ...valid, key: "pay" },
      { ...valid, color: "tile-9" },
      { ...valid, version: 0 },
      { name: "Payments", key: "PAY", color: "tile-1" },
    ]) {
      const response = await update(svc, owner, space.id, body);
      assert.equal(response.status, 400, JSON.stringify(body));
    }

    const denied = await startService({ spaceEntitlement: "deny" });
    try {
      const d1 = await denied.d1();
      const deniedOwner = await createTestAccount(d1);
      await seedSpaces(d1, deniedOwner, [{ id: "seeded", name: "Seeded", key: "SEE" }]);
      const response = await update(denied, deniedOwner, "seeded", { ...valid, key: "SEE" });
      assert.equal(response.status, 402);
      assert.equal(await errorCode(response), "ENTITLEMENT_REQUIRED");
    } finally {
      await denied.dispose();
    }
  });
});
