import assert from "node:assert/strict";

import { afterEach, describe, test } from "vitest";

import { createTestAccount, type TestAccount } from "./accounts.ts";
import { certifyGrantChange } from "./grant-fixtures.ts";
import { startService, type ServiceOptions, type TestService } from "./service.ts";
import { addWorkspaceMember, seedWorkspaces } from "./workspaces.ts";

// Workspace API (ADR-0045, ADR-0044) through the built API Worker on miniflare D1 with committed migrations.
// Members join through the shared Workspace test factory; rows the API cannot create (deleted Workspaces, former keys) are
// seeded directly in D1.

const WEB = "https://web.test";

function headers(token: string | undefined): Record<string, string> {
  return {
    Origin: WEB,
    "Content-Type": "application/json",
    ...(token && { Authorization: `Bearer ${token}` }),
  };
}

function createWorkspace(
  service: TestService,
  account: TestAccount | undefined,
  body: unknown,
  ip?: string,
) {
  return service.fetch("/v1/workspaces", {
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
  const response = await service.fetch("/v1/workspaces", {
    headers: headers(account.sessionToken),
  });
  assert.equal(response.status, 200);
  const value: unknown = await response.json();
  assert.ok(Array.isArray(value));
  return value;
}

async function errorCode(response: Response): Promise<unknown> {
  return (await json(response)).code;
}

describe("Workspace API: create, list, get", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  async function start(options: ServiceOptions = {}) {
    service = await startService(options);
    return service;
  }

  test("Two Owners racing for an address get one Workspace and one usable suggestion", async () => {
    const svc = await start();
    const first = await createTestAccount(await svc.d1());
    const second = await createTestAccount(await svc.d1());
    const input = { name: "Payments Team", key: "PAY", color: "tile-1", address: "payments-team" };
    const results = await Promise.all([
      createWorkspace(svc, first, input),
      createWorkspace(svc, second, { ...input, address: "PAYMENTS-TEAM" }),
    ]);
    assert.deepEqual(
      results.map((r) => r.status).sort((a, b) => a - b),
      [201, 409],
    );
    const losing = results[0]?.status === 409 ? first : second;
    const conflict = results.find((r) => r.status === 409);
    assert.ok(conflict);
    const { code, data } = await json(conflict);
    assert.equal(code, "WORKSPACE_ADDRESS_TAKEN");
    assert.deepEqual(data, { suggestion: "payments-team-2" });
    assert.deepEqual(await list(svc, losing), []);
    assert.equal(
      (await createWorkspace(svc, losing, { ...input, address: "payments-team-2" })).status,
      201,
    );
  });

  test("Only a member can resolve a Workspace address to its details", async () => {
    const svc = await start();
    const db = await svc.d1();
    const owner = await createTestAccount(db);
    const member = await createTestAccount(db);
    const other = await createTestAccount(db);
    const input = { name: "Private", key: "PAY", color: "tile-1", address: "payments" };
    const created = await json(await createWorkspace(svc, owner, input));
    await addWorkspaceMember(db, created.id, member);
    const get = (account: TestAccount | undefined, route: string) =>
      svc.fetch("/v1/workspaces/" + route, { headers: headers(account?.sessionToken) });
    const rename = (account: TestAccount, version: number, address: string) =>
      svc.fetch("/v1/workspaces/" + String(created.id), {
        method: "PUT",
        headers: headers(account.sessionToken),
        body: JSON.stringify({ version, address }),
      });
    const resolve = "resolve-address?address=PAYMENTS";
    assert.equal((await get(undefined, resolve)).status, 401);
    assert.equal((await rename(member, 1, "new-name")).status, 403);
    assert.equal((await rename(owner, 1, "new-name")).status, 200);
    assert.equal((await rename(owner, 1, "old-name")).status, 409);
    const result = await json(await get(member, resolve));
    assert.deepEqual(result, { kind: "member", workspace: (await list(svc, member))[0] });
    const renamed = await json(await get(member, String(created.id)));
    assert.equal(renamed.address, "new-name");
    assert.deepEqual(renamed.formerAddresses, ["payments"]);
    assert.deepEqual(await json(await get(other, resolve)), {
      kind: "request",
      workspaceId: created.id,
    });
    assert.deepEqual(await json(await get(other, "resolve-address?address=absent")), {
      kind: "missing",
    });
    assert.deepEqual(await json(await get(other, "address?address=payments")), {
      available: false,
      suggestion: "payments-2",
    });
    assert.equal((await createWorkspace(svc, other, input)).status, 409);
    assert.equal((await rename(owner, 2, "payments")).status, 200);
    await db.prepare("DELETE FROM workspaces WHERE id=?").bind(created.id).run();
    assert.deepEqual(await json(await get(other, resolve)), { kind: "missing" });
    assert.equal((await createWorkspace(svc, other, input)).status, 409);
  });

  test("create makes the creator the only Owner and returns the Workspace view", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1(), { name: "Owner" });
    const before = Date.now();
    const response = await createWorkspace(svc, owner, {
      name: "  Payments  ",
      address: "payments",
      key: "PAY",
      color: "tile-2",
    });
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), WEB);
    const workspace = await json(response);
    assert.match(
      String(workspace.id),
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    assert.deepEqual(
      { ...workspace, id: undefined, createdAt: undefined, updatedAt: undefined },
      {
        id: undefined,
        name: "Payments",
        address: "payments",
        formerAddresses: [],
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
    assert.ok(Number(workspace.createdAt) >= before && workspace.createdAt === workspace.updatedAt);

    const got = await svc.fetch(`/v1/workspaces/${String(workspace.id)}`, {
      headers: headers(owner.sessionToken),
    });
    assert.equal(got.status, 200);
    assert.deepEqual(await json(got), workspace);
    assert.deepEqual(await list(svc, owner), [workspace]);
  });

  test("a key is unique per Owner but two Owners may share it", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const first = await createTestAccount(d1, { email: "first@example.com" });
    const second = await createTestAccount(d1, { email: "second@example.com" });
    const input = { name: "Payments", key: "PAY", address: "payments", color: "tile-1" };
    assert.equal((await createWorkspace(svc, first, input)).status, 201);

    const taken = await createWorkspace(svc, first, { ...input, name: "Other" });
    assert.equal(taken.status, 409);
    assert.equal(await errorCode(taken), "WORKSPACE_KEY_TAKEN");
    assert.equal(
      (await createWorkspace(svc, second, { ...input, address: "payments-2" })).status,
      201,
    );
    assert.equal((await list(svc, first)).length, 1);
  });

  test("deleted Workspaces and former keys keep the key reserved", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const created = await json(
      await createWorkspace(svc, owner, {
        name: "Old",
        key: "OLD",
        address: "old",
        color: "tile-1",
      }),
    );
    await certifyGrantChange(d1, created.id, () =>
      d1
        .prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?")
        .bind(Date.now(), created.id)
        .run(),
    );
    await d1
      .prepare(
        "INSERT INTO workspace_key_aliases (workspace_id, owner_account_id, key, retired_at) VALUES (?, ?, 'FMR', ?)",
      )
      .bind(created.id, owner.accountId, Date.now())
      .run();

    for (const key of ["OLD", "FMR"]) {
      const response = await createWorkspace(svc, owner, {
        name: "New",
        key,
        address: key.toLowerCase(),
        color: "tile-1",
      });
      assert.equal(await errorCode(response), "WORKSPACE_KEY_TAKEN", key);
    }
  });

  test("invalid names, keys, and colors are rejected", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const valid = { name: "Payments", key: "PAY", address: "payments", color: "tile-1" };
    const invalid = [
      { ...valid, name: "   " },
      { ...valid, address: undefined },
      { ...valid, address: "pricing" },
      { ...valid, address: "COMPUTERS" },
      { ...valid, name: "x".repeat(65) },
      { ...valid, key: "P" },
      { ...valid, key: "PAYMEN" },
      { ...valid, key: "pay" },
      { ...valid, key: "PA1" },
      { ...valid, color: "tile-5" },
      { ...valid, color: "#ff0000" },
    ];
    for (const body of invalid) {
      const response = await createWorkspace(svc, owner, body);
      assert.equal(response.status, 400, JSON.stringify(body));
    }
    const longest = await createWorkspace(svc, owner, { ...valid, name: ` ${"x".repeat(64)} ` });
    assert.equal(longest.status, 201);
    assert.deepEqual(await list(svc, owner).then((workspaces) => workspaces.length), 1);
  });

  test("list and get show only live Workspaces the Account belongs to", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const member = await createTestAccount(d1, { email: "member@example.com" });
    const stranger = await createTestAccount(d1, { email: "stranger@example.com" });
    const shared = await json(
      await createWorkspace(svc, owner, {
        name: "Shared",
        key: "SHR",
        address: "shared",
        color: "tile-1",
      }),
    );
    const gone = await json(
      await createWorkspace(svc, owner, {
        name: "Gone",
        key: "GON",
        address: "gone",
        color: "tile-2",
      }),
    );
    await addWorkspaceMember(d1, shared.id, member);
    await certifyGrantChange(d1, gone.id, () =>
      d1
        .prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?")
        .bind(Date.now(), gone.id)
        .run(),
    );

    const memberView = await list(svc, member);
    assert.equal(memberView.length, 1);
    assert.deepEqual(memberView[0], { ...shared, role: "member", memberCount: 2 });
    assert.deepEqual(
      (await list(svc, owner)).map((workspace) => (workspace as Record<string, unknown>).key),
      ["SHR"],
    );
    assert.deepEqual(await list(svc, stranger), []);

    for (const [account, id] of [
      [stranger, shared.id],
      [owner, gone.id],
      [owner, "01930000-0000-7000-8000-000000000000"],
    ] as const) {
      const response = await svc.fetch(`/v1/workspaces/${String(id)}`, {
        headers: headers(account.sessionToken),
      });
      assert.equal(response.status, 404);
      assert.equal(await errorCode(response), "NOT_FOUND");
    }
  });

  test("an Owner may have at most 100 live Workspaces", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const now = Date.now();
    const statements = Array.from({ length: 100 }, (_, index) =>
      d1
        .prepare(
          "INSERT INTO workspaces (id, owner_account_id, name, key, address, color, version, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, 'tile-1', 1, ?, ?, ?)",
        )
        .bind(
          `seed-${index}`,
          owner.accountId,
          `Seed ${index}`,
          `seed-${index}`,
          `S${String.fromCodePoint(65 + Math.floor(index / 26))}${String.fromCodePoint(65 + (index % 26))}`,
          now,
          now,
          // One deleted Workspace does not count toward the limit.
          index === 0 ? now : null,
        ),
    );
    await d1.batch(statements);

    assert.equal(
      (
        await createWorkspace(svc, owner, {
          name: "Ninety-nine",
          key: "LAST",
          address: "ninety-nine",
          color: "tile-1",
        })
      ).status,
      201,
    );
    const over = await createWorkspace(svc, owner, {
      name: "Over",
      key: "OVER",
      address: "over",
      color: "tile-1",
    });
    assert.equal(over.status, 409);
    assert.equal(await errorCode(over), "WORKSPACE_LIMIT_REACHED");
  });

  test("a denying entitlement refuses writes with ENTITLEMENT_REQUIRED", async () => {
    const svc = await start({ workspaceEntitlement: "deny" });
    const owner = await createTestAccount(await svc.d1());
    const response = await createWorkspace(svc, owner, {
      name: "Pay",
      address: "pay",
      key: "PAY",
      color: "tile-1",
    });
    assert.equal(response.status, 402);
    assert.equal(await errorCode(response), "ENTITLEMENT_REQUIRED");
    assert.deepEqual(await list(svc, owner), []);
  });

  test("no binding can switch the production Worker to a denying entitlement", async () => {
    const svc = await start({ bindings: { SIGO_WORKSPACE_ENTITLEMENT: "deny" } });
    const owner = await createTestAccount(await svc.d1());
    const response = await createWorkspace(svc, owner, {
      name: "Pay",
      address: "pay",
      key: "PAY",
      color: "tile-1",
    });
    assert.equal(response.status, 201);
  });

  test("calls without a session are unauthorized and preflight allows the Web origin", async () => {
    const svc = await start();
    const anonymous = await svc.fetch("/v1/workspaces", { headers: headers(undefined) });
    assert.equal(anonymous.status, 401);
    assert.equal(await errorCode(anonymous), "UNAUTHORIZED");
    const created = await createWorkspace(svc, undefined, {
      name: "P",
      address: "pa",
      key: "PA",
      color: "tile-1",
    });
    assert.equal(created.status, 401);

    const preflight = await svc.fetch("/v1/workspaces", {
      method: "OPTIONS",
      headers: { Origin: WEB, "Access-Control-Request-Method": "POST" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), WEB);
    const unknown = await svc.fetch("/v1/workspaces/a/b/c", { headers: headers(undefined) });
    assert.equal(unknown.status, 404);
  });

  test("the former /v1/spaces routes are gone", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1(), { name: "Owner" });
    for (const path of ["/v1/spaces", "/v1/spaces/openapi.json", "/v1/spaces/inbox"]) {
      const response = await svc.fetch(path, { headers: headers(owner.sessionToken) });
      assert.equal(response.status, 404, path);
    }
    const created = await svc.fetch("/v1/spaces", {
      method: "POST",
      headers: headers(owner.sessionToken),
      body: JSON.stringify({ name: "Payments", key: "PAY", address: "payments", color: "tile-1" }),
    });
    assert.equal(created.status, 404);
  });
});

describe("Workspace API: OpenAPI document", () => {
  let service: TestService | undefined;
  afterEach(async () => {
    await service?.dispose();
    service = undefined;
  });

  test("a signed-in Account reads an OpenAPI document that lists every Workspace route", async () => {
    service = await startService();
    const owner = await createTestAccount(await service.d1());
    const anonymous = await service.fetch("/v1/workspaces/openapi.json", {
      headers: headers(undefined),
    });
    assert.equal(anonymous.status, 401);

    const response = await service.fetch("/v1/workspaces/openapi.json", {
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
      "DELETE /workspaces/{id}",
      "DELETE /workspaces/{id}/lark",
      "DELETE /workspaces/{id}/members/{accountId}",
      "GET /workspaces",
      "GET /workspaces/address",
      "GET /workspaces/collaborators",
      "GET /workspaces/deleted",
      "GET /workspaces/inbox",
      "GET /workspaces/resolve-address",
      "GET /workspaces/{id}",
      "GET /workspaces/{id}/access-requests",
      "GET /workspaces/{id}/invitations",
      "GET /workspaces/{id}/invite-link",
      "GET /workspaces/{id}/lark",
      "GET /workspaces/{id}/lark/changes",
      "GET /workspaces/{id}/lark/verification",
      "GET /workspaces/{id}/members",
      "GET /workspaces/{id}/members/events",
      "GET /workspaces/{id}/members/{accountId}/impact",
      "GET /workspaces/{id}/transfer",
      "PATCH /workspaces/{id}/lark",
      "PATCH /workspaces/{id}/lark/verification",
      "POST /workspaces",
      "POST /workspaces/access-requests",
      "POST /workspaces/access-requests/status",
      "POST /workspaces/access-requests/{requestId}/withdraw",
      "POST /workspaces/inbox/notifications/{notificationId}/read",
      "POST /workspaces/invitations/accept",
      "POST /workspaces/invitations/decline",
      "POST /workspaces/invitations/preview",
      "POST /workspaces/invite-link/join",
      "POST /workspaces/invite-link/preview",
      "POST /workspaces/{id}/access-requests/{requestId}/approve",
      "POST /workspaces/{id}/access-requests/{requestId}/decline",
      "POST /workspaces/{id}/invitations",
      "POST /workspaces/{id}/invitations/check",
      "POST /workspaces/{id}/invitations/{invitationId}/resend",
      "POST /workspaces/{id}/invitations/{invitationId}/revoke",
      "POST /workspaces/{id}/invite-link/reset",
      "POST /workspaces/{id}/lark",
      "POST /workspaces/{id}/lark/changes",
      "POST /workspaces/{id}/leave",
      "POST /workspaces/{id}/restore",
      "POST /workspaces/{id}/transfer",
      "POST /workspaces/{id}/transfer/accept",
      "POST /workspaces/{id}/transfer/cancel",
      "POST /workspaces/{id}/transfer/decline",
      "PUT /workspaces/{id}",
      "PUT /workspaces/{id}/invite-link",
      "PUT /workspaces/{id}/lark",
      "PUT /workspaces/{id}/lark/verification",
      "PUT /workspaces/{id}/members/{accountId}/role",
    ]);
  });
});

describe("Workspace API: update", () => {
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
    return svc.fetch(`/v1/workspaces/${String(id)}`, {
      method: "PUT",
      headers: headers(account.sessionToken),
      body: JSON.stringify(body),
    });
  }

  async function get(svc: TestService, account: TestAccount, id: unknown) {
    return json(
      await svc.fetch(`/v1/workspaces/${String(id)}`, { headers: headers(account.sessionToken) }),
    );
  }

  test("the Owner changes name, key, and color with the expected version", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const created = await json(
      await createWorkspace(svc, owner, {
        name: "Payments",
        key: "PAY",
        address: "payments",
        color: "tile-1",
      }),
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
      await createWorkspace(svc, owner, {
        name: "Payments",
        key: "PAY",
        address: "payments",
        color: "tile-1",
      }),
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
      .prepare("SELECT key FROM workspace_key_aliases WHERE workspace_id = ?")
      .bind(created.id)
      .all();
    assert.deepEqual(aliases.results, []);

    const empty = await update(svc, owner, created.id, { version: 3 });
    assert.equal(empty.status, 400);
    assert.equal((await get(svc, owner, created.id)).version, 3);
  });

  test("Members get OWNER_ONLY; non-members and deleted Workspaces get NOT_FOUND", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const member = await createTestAccount(d1, { email: "member@example.com" });
    const stranger = await createTestAccount(d1, { email: "stranger@example.com" });
    const workspace = await json(
      await createWorkspace(svc, owner, {
        name: "Payments",
        key: "PAY",
        address: "payments",
        color: "tile-1",
      }),
    );
    const gone = await json(
      await createWorkspace(svc, owner, {
        name: "Gone",
        key: "GON",
        address: "gone",
        color: "tile-1",
      }),
    );
    await addWorkspaceMember(d1, workspace.id, member);
    await certifyGrantChange(d1, gone.id, () =>
      d1
        .prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?")
        .bind(Date.now(), gone.id)
        .run(),
    );
    const body = { name: "Hijacked", key: "PAY", address: "hijacked", color: "tile-2", version: 1 };

    const asMember = await update(svc, member, workspace.id, body);
    assert.equal(asMember.status, 403);
    assert.equal(await errorCode(asMember), "OWNER_ONLY");
    for (const [account, id] of [
      [stranger, workspace.id],
      [owner, gone.id],
      [owner, "01930000-0000-7000-8000-000000000000"],
    ] as const) {
      const response = await update(svc, account, id, body);
      assert.equal(response.status, 404);
      assert.equal(await errorCode(response), "NOT_FOUND");
    }
    assert.equal((await get(svc, owner, workspace.id)).name, "Payments");
  });
  test("a stale version gets VERSION_CONFLICT with the latest Workspace and changes nothing", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const created = await json(
      await createWorkspace(svc, owner, {
        name: "Payments",
        key: "PAY",
        address: "payments",
        color: "tile-1",
      }),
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
    const fresh = await createWorkspace(svc, owner, {
      name: "Other",
      key: "OVR",
      address: "other",
      color: "tile-1",
    });
    assert.equal(fresh.status, 201);
  });

  test("a changed key stays reserved as an alias until the Workspace takes it back", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1, { email: "owner@example.com" });
    const other = await createTestAccount(d1, { email: "other@example.com" });
    const workspace = await json(
      await createWorkspace(svc, owner, {
        name: "Payments",
        key: "PAY",
        address: "payments",
        color: "tile-1",
      }),
    );
    const renamed = await json(
      await update(svc, owner, workspace.id, {
        name: "Payments",
        key: "PMT",
        color: "tile-1",
        version: 1,
      }),
    );
    assert.equal(renamed.key, "PMT");

    const reuse = await createWorkspace(svc, owner, {
      name: "New",
      key: "PAY",
      address: "new-team",
      color: "tile-1",
    });
    assert.equal(reuse.status, 409);
    assert.equal(await errorCode(reuse), "WORKSPACE_KEY_TAKEN");
    // Another Owner's key workspace is separate.
    assert.equal(
      (
        await createWorkspace(svc, other, {
          name: "Theirs",
          key: "PAY",
          address: "theirs",
          color: "tile-1",
        })
      ).status,
      201,
    );

    const back = await update(svc, owner, workspace.id, {
      name: "Payments",
      key: "PAY",
      color: "tile-1",
      version: 2,
    });
    assert.equal(back.status, 200);
    assert.equal((await json(back)).key, "PAY");
    const aliases = await d1
      .prepare("SELECT key FROM workspace_key_aliases WHERE workspace_id = ? ORDER BY key")
      .bind(workspace.id)
      .all<{ key: string }>();
    assert.deepEqual(
      aliases.results.map(({ key }) => key),
      ["PMT"],
    );
  });

  test("a key used by another of the Owner's Workspaces, deleted Workspaces, or their former keys is taken", async () => {
    const svc = await start();
    const d1 = await svc.d1();
    const owner = await createTestAccount(d1);
    const workspace = await json(
      await createWorkspace(svc, owner, {
        name: "Payments",
        key: "PAY",
        address: "payments",
        color: "tile-1",
      }),
    );
    const live = await json(
      await createWorkspace(svc, owner, {
        name: "Platform",
        key: "PLT",
        address: "platform",
        color: "tile-2",
      }),
    );
    const gone = await json(
      await createWorkspace(svc, owner, {
        name: "Gone",
        key: "GON",
        address: "gone",
        color: "tile-3",
      }),
    );
    await certifyGrantChange(d1, gone.id, () =>
      d1
        .prepare("UPDATE workspaces SET deleted_at = ? WHERE id = ?")
        .bind(Date.now(), gone.id)
        .run(),
    );
    await d1
      .prepare(
        "INSERT INTO workspace_key_aliases (workspace_id, owner_account_id, key, retired_at) VALUES (?, ?, 'FMR', ?)",
      )
      .bind(live.id, owner.accountId, Date.now())
      .run();

    for (const key of ["PLT", "GON", "FMR"]) {
      const response = await update(svc, owner, workspace.id, {
        name: "Payments",
        key,
        color: "tile-1",
        version: 1,
      });
      assert.equal(response.status, 409, key);
      assert.equal(await errorCode(response), "WORKSPACE_KEY_TAKEN", key);
    }
    const unchanged = await get(svc, owner, workspace.id);
    assert.equal(unchanged.key, "PAY");
    assert.equal(unchanged.version, 1);
  });

  test("invalid input is rejected and a denying entitlement refuses with ENTITLEMENT_REQUIRED", async () => {
    const svc = await start();
    const owner = await createTestAccount(await svc.d1());
    const workspace = await json(
      await createWorkspace(svc, owner, {
        name: "Payments",
        key: "PAY",
        address: "payments",
        color: "tile-1",
      }),
    );
    const valid = {
      name: "Payments",
      key: "PAY",
      address: "payments",
      color: "tile-1",
      version: 1,
    };
    for (const body of [
      { ...valid, name: " " },
      { ...valid, key: "pay" },
      { ...valid, color: "tile-9" },
      { ...valid, version: 0 },
      { name: "Payments", key: "PAY", address: "payments", color: "tile-1" },
    ]) {
      const response = await update(svc, owner, workspace.id, body);
      assert.equal(response.status, 400, JSON.stringify(body));
    }

    const denied = await startService({ workspaceEntitlement: "deny" });
    try {
      const d1 = await denied.d1();
      const deniedOwner = await createTestAccount(d1);
      await seedWorkspaces(d1, deniedOwner, [{ id: "seeded", name: "Seeded", key: "SEE" }]);
      const response = await update(denied, deniedOwner, "seeded", { ...valid, key: "SEE" });
      assert.equal(response.status, 402);
      assert.equal(await errorCode(response), "ENTITLEMENT_REQUIRED");
    } finally {
      await denied.dispose();
    }
  });
});
